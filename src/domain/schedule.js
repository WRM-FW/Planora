/**
 * 派生层：把「所有计划 + 某一天 + 筛选」算成可以直接渲染的视图模型，
 * 单日一份（buildDayView），启动总览的 7 天再拼一份（buildSevenDayView）。
 * UI 只读这份结果，不再自己判断业务规则 —— 这是本项目「UI / 逻辑 / 数据」分层的落点。
 */
import { DEFAULT_WINDOW, OVERVIEW_DAYS_AFTER, OVERVIEW_DAYS_BEFORE } from "../config.js";
import {
  addDays, diffDays, minutesFromTime, nowMinutes, relativeDayLabel, todayKey, formatClock
} from "./datetime.js";
import { occurrencesOn } from "./recurrence.js";
import { priorityRank } from "./plan.js";

/** 统计：当天计划数、已完成数、完成率（后续统计页可直接复用）。 */
export function summarize(occurrences) {
  let done = 0;
  let doing = 0;
  let todo = 0;
  (occurrences || []).forEach(function (o) {
    if (o.status === "done") done += 1;
    else if (o.status === "doing") doing += 1;
    else todo += 1;
  });
  const total = (occurrences || []).length;
  return {
    total: total,
    done: done,
    doing: doing,
    todo: todo,
    open: total - done,
    rate: total === 0 ? 0 : Math.round((done / total) * 100)
  };
}

/** 时间顺序优先，其次优先级，最后标题 —— 让列表和当天日程一致。 */
export function sortOccurrences(list) {
  return (list || []).slice().sort(function (a, b) {
    const byStart = minutesFromTime(a.plan.start) - minutesFromTime(b.plan.start);
    if (byStart) return byStart;
    const byPriority = priorityRank(a.plan.priority) - priorityRank(b.plan.priority);
    if (byPriority) return byPriority;
    return String(a.plan.title).localeCompare(String(b.plan.title), "zh-Hans-CN");
  });
}

export function filterOccurrences(list, filter) {
  if (filter === "open") return (list || []).filter(function (o) { return o.status !== "done"; });
  if (filter === "done") return (list || []).filter(function (o) { return o.status === "done"; });
  return (list || []).slice();
}

export function countByFilter(occurrences) {
  const stats = summarize(occurrences);
  return { all: stats.total, open: stats.open, done: stats.done };
}

/**
 * 时间轴泳道分配：按开始时间贪心装箱，重叠的计划各占一列。
 * 返回 items（带 lane）与 laneCount。
 */
export function packLanes(occurrences) {
  const sorted = sortOccurrences(occurrences);
  const laneEnds = [];
  const items = sorted.map(function (o) {
    // 已经 decorate 过的出现自带 start/end/duration，这里只对裸 occurrence 兜底。
    const interval = Number.isFinite(o.start) && Number.isFinite(o.end)
      ? { start: o.start, end: o.end, duration: o.end - o.start }
      : resolveInterval(o.plan);
    const start = interval.start;
    const end = interval.end;
    let lane = -1;
    for (let i = 0; i < laneEnds.length; i += 1) {
      if (laneEnds[i] <= start) { lane = i; break; }
    }
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(end); }
    else laneEnds[lane] = end;
    return {
      id: o.id,
      plan: o.plan,
      dateKey: o.dateKey,
      status: o.status,
      isRepeat: o.isRepeat,
      start: start,
      end: end,
      duration: interval.duration,
      lane: lane
    };
  });
  return { items: items, laneCount: Math.max(1, laneEnds.length) };
}

/** 时间轴可见范围：默认 06–22 点，有计划超出就自动扩边（写到 24 点为止）。 */
export function computeWindow(items, override) {
  const base = override || DEFAULT_WINDOW;
  let startHour = base.startHour;
  let endHour = base.endHour;
  (items || []).forEach(function (item) {
    startHour = Math.min(startHour, Math.floor(item.start / 60));
    endHour = Math.max(endHour, Math.ceil(item.end / 60));
  });
  startHour = Math.max(0, startHour);
  endHour = Math.min(24, Math.max(endHour, startHour + 1));
  return {
    startHour: startHour,
    endHour: endHour,
    startMinutes: startHour * 60,
    endMinutes: endHour * 60
  };
}

/** 结束时间必须晚于开始时间；数据非法时给一个兜底长度，保证界面不会算出 NaN。 */
export function resolveInterval(plan) {
  const rawStart = minutesFromTime(plan.start);
  const start = Number.isFinite(rawStart) ? rawStart : 0;
  const rawEnd = minutesFromTime(plan.end);
  const end = Number.isFinite(rawEnd) && rawEnd > start ? rawEnd : start + 15;
  return { start: start, end: end, duration: end - start };
}

/** 给一次出现打上「现在 / 已过时段」这类时间语境，并算出时长。 */
function decorate(occurrence, dateKey, clockMinutes, isToday) {
  const interval = resolveInterval(occurrence.plan);
  const done = occurrence.status === "done";
  const isNow = isToday && !done && clockMinutes >= interval.start && clockMinutes < interval.end;
  return Object.assign({}, occurrence, {
    start: interval.start,
    end: interval.end,
    duration: interval.duration,
    isNow: isNow,
    isPast: isToday && !done && !isNow && interval.end <= clockMinutes,
    isDone: done
  });
}

/**
 * 当日视图模型。
 * @param {{plans: Array, dateKey: string, filter?: string, now?: Date, window?: object}} input
 */
/**
 * 当日视图模型。
 * src.events 是「外部日历事件」（已按当天 + 显示开关筛好），它们与原生计划一起排版
 * （时间轴不能重叠），但统计、筛选计数、空状态一律只算原生计划 ——
 * 订阅数据不参与 Planora 自己的完成度语义，也不该被误当成可编辑任务。
 */
export function buildDayView(input) {
  const src = input || {};
  const plans = src.plans || [];
  const now = src.now || new Date();
  const dateKey = src.dateKey || todayKey(now);
  const filter = src.filter || "all";
  const today = todayKey(now);
  const isToday = dateKey === today;
  const clock = nowMinutes(now);

  const all = sortOccurrences(occurrencesOn(plans, dateKey)).map(function (o) {
    return decorate(o, dateKey, clock, isToday);
  });

  const events = sortOccurrences((src.events || []).map(function (plan) {
    return { id: plan.id, plan: plan, dateKey: dateKey, status: "todo", isRepeat: false, isEvent: true };
  })).map(function (o) {
    return decorate(o, dateKey, clock, isToday);
  });

  // 两种来源合在一起排泳道，视觉上才不会互相盖住；排完再各自发回。
  const packed = packLanes(all.concat(events));
  const laneById = {};
  packed.items.forEach(function (item) { laneById[item.id] = item.lane; });
  const laneCount = packed.laneCount;

  const decorated = all.map(function (o) {
    return Object.assign({}, o, { lane: laneById[o.id] || 0, laneCount: laneCount });
  });
  const decoratedEvents = events.map(function (o) {
    return Object.assign({}, o, { lane: laneById[o.id] || 0, laneCount: laneCount });
  });

  const visibleIds = {};
  filterOccurrences(decorated, filter).forEach(function (o) { visibleIds[o.id] = true; });
  const visible = decorated.filter(function (o) { return visibleIds[o.id]; });

  let current = null;
  decorated.forEach(function (o) { if (!current && o.isNow) current = o; });

  return {
    dateKey: dateKey,
    todayKey: today,
    isToday: isToday,
    all: decorated,
    visible: visible,
    events: decoratedEvents,
    laneCount: laneCount,
    stats: summarize(decorated),
    counts: countByFilter(decorated),
    window: computeWindow(decorated.concat(decoratedEvents), src.window),
    clock: { minutes: clock, label: formatClock(now) },
    hasPlans: decorated.length > 0,
    hasEvents: decoratedEvents.length > 0,
    current: current
  };
}

/**
 * 7 天总览视图模型：窗口锚点往前 OVERVIEW_DAYS_BEFORE 天、往后 OVERVIEW_DAYS_AFTER 天。
 * 启动时锚点就是今天，所以一打开直接看到昨天、当天与未来 5 天的全部日程。
 * 焦点日与窗口分离：点日期只切焦点日（isAnchor 标记），窗口不动；
 * 只有 << / >> 平移窗口。
 *
 * 逐日复用 buildDayView：排序、筛选、「现在/已过」标记、统计口径与单日视图完全一致；
 * 外部事件同样只读混排、不进完成统计，「已完成」筛选下不出现。
 * @param {{plans: Array, anchorDateKey?: string, focusDateKey?: string, filter?: string,
 *          now?: Date, eventsForDate?: function(string): Array}} input
 */
export function buildSevenDayView(input) {
  const src = input || {};
  const plans = src.plans || [];
  const now = src.now || new Date();
  const anchorDateKey = src.anchorDateKey || todayKey(now);
  const focusDateKey = src.focusDateKey || anchorDateKey;
  const filter = src.filter || "all";
  const today = todayKey(now);
  const eventsForDate = typeof src.eventsForDate === "function"
    ? src.eventsForDate
    : function () { return []; };

  const days = [];
  for (let offset = -OVERVIEW_DAYS_BEFORE; offset <= OVERVIEW_DAYS_AFTER; offset += 1) {
    const dateKey = addDays(anchorDateKey, offset);
    const day = buildDayView({
      plans: plans,
      events: eventsForDate(dateKey) || [],
      dateKey: dateKey,
      filter: filter,
      now: now
    });
    const shownEvents = filter === "done" ? [] : day.events;
    // 计划与事件按开始时间穿插，和单日清单的排法一致；每一项都带自己的 dateKey，
    // 总览里勾选/切换状态时按那一天生效，重复计划不会误改到焦点日。
    const items = sortOccurrences(day.visible.concat(shownEvents));
    days.push({
      dateKey: dateKey,
      offset: offset,
      relativeLabel: relativeDayLabel(dateKey, today),
      isToday: dateKey === today,
      isAnchor: dateKey === focusDateKey,
      isPastDay: diffDays(dateKey, today) < 0,
      items: items,
      visible: day.visible,
      events: shownEvents,
      stats: day.stats,
      counts: day.counts,
      hasPlans: day.hasPlans,
      hasEvents: day.hasEvents
    });
  }

  // stats 是 7 天原生计划的全量统计（不受筛选影响，和单日 stats 口径一致）；
  // visibleTotal 才是筛选后真正摆在总览里的计划条数。
  const stats = { total: 0, done: 0, doing: 0, todo: 0, open: 0, rate: 0 };
  let visibleTotal = 0;
  let eventTotal = 0;
  days.forEach(function (day) {
    stats.total += day.stats.total;
    stats.done += day.stats.done;
    stats.doing += day.stats.doing;
    stats.todo += day.stats.todo;
    visibleTotal += day.visible.length;
    eventTotal += day.events.length;
  });
  stats.open = stats.total - stats.done;
  stats.rate = stats.total === 0 ? 0 : Math.round((stats.done / stats.total) * 100);

  return {
    anchorDateKey: anchorDateKey,
    todayKey: today,
    startDateKey: days[0].dateKey,
    endDateKey: days[days.length - 1].dateKey,
    days: days,
    stats: stats,
    visibleTotal: visibleTotal,
    eventTotal: eventTotal
  };
}
