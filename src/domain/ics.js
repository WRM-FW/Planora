/**
 * ICS（RFC 5545）解析：把订阅源 / 本地 .ics 文本读成事件，再按天展开出现实例。
 *
 * 零依赖，只做本项目用得上的子集，但把边界处理干净：
 *   · 折行还原（续行以单个空格/制表符开头）
 *   · 只认 VEVENT 块 —— VTIMEZONE 里也有 DTSTART/RRULE，绝不能当事件
 *   · 全天事件（DTSTART;VALUE=DATE）、定时事件（TZID=... / 结尾 Z 的 UTC）
 *   · RRULE：FREQ=DAILY|WEEKLY|MONTHLY|YEARLY + INTERVAL / COUNT / UNTIL / BYDAY / BYMONTHDAY / BYMONTH
 *   · EXDATE 排除、RDATE 追加
 *   · UID 去重；缺 SUMMARY/DTSTART 的坏事件丢弃而不是让整份日历失败
 *
 * 时区口径：本机就在日历所用的时区（课程表/计划表都是 Asia/Shanghai），
 * 所以带 TZID 的时间按「墙上时间」原样取用，不做换区换算；只有 Z 结尾的 UTC
 * 才折算到本地。这样 16:30 的课在时间轴上就落在 16:30，不会整体偏移。
 */
import { pad2 } from "./datetime.js";

const DAY_INDEX = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const MAX_EVENTS = 5000;
const COUNT_SCAN_CAP = 500;      // 带 COUNT 的规则最多往前数这么多次，防病态规则跑飞

/* ---------- 日期工具（全部按 Y/M/D 整数算，避开 Date 的本地时区陷阱） ---------- */

function fromKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  if (!m) return null;
  return { y: +m[1], m: +m[2], d: +m[3] };
}

function toKey(p) {
  return p.y + "-" + pad2(p.m) + "-" + pad2(p.d);
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 0=周日 … 6=周六 */
function weekday(p) {
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
}

/** b - a，单位：天 */
function diffDays(a, b) {
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
}

function addDays(p, n) {
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function addMonths(p, n) {
  const total = (p.y * 12 + (p.m - 1)) + n;
  const y = Math.floor(total / 12);
  const m = (total % 12 + 12) % 12 + 1;
  return { y: y, m: m, d: Math.min(p.d, daysInMonth(y, m)) };
}

/* ---------- 属性与时间值 ---------- */

/** "DTSTART;TZID=Asia/Shanghai:20261102T163000" → {name, params, value} */
function splitProp(line) {
  const colon = line.indexOf(":");
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts = head.split(";");
  const params = {};
  for (let i = 1; i < parts.length; i += 1) {
    const eq = parts[i].indexOf("=");
    if (eq > 0) params[parts[i].slice(0, eq).toUpperCase()] = parts[i].slice(eq + 1);
  }
  return { name: parts[0].toUpperCase(), params: params, value: value.trim() };
}

/**
 * ICS 时间值 → { date:"YYYY-MM-DD", time:"HH:MM"|null, allDay:bool }
 * 支持 YYYYMMDD、YYYYMMDDTHHMMSS、YYYYMMDDTHHMMSSZ。
 */
export function parseDateTime(value) {
  const v = String(value || "").trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m) return { date: m[1] + "-" + m[2] + "-" + m[3], time: null, allDay: true };
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const date = m[1] + "-" + m[2] + "-" + m[3];
  if (!m[7]) return { date: date, time: m[4] + ":" + m[5], allDay: false };
  // UTC：折算到本机墙上时间
  const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  if (isNaN(t.getTime())) return null;
  return {
    date: t.getFullYear() + "-" + pad2(t.getMonth() + 1) + "-" + pad2(t.getDate()),
    time: pad2(t.getHours()) + ":" + pad2(t.getMinutes()),
    allDay: false
  };
}

/** RRULE 值 → 结构化规则；只挑我们用得上的字段。 */
export function parseRRule(value) {
  const out = { freq: null, interval: 1, count: null, until: null, byday: [], bymonthday: [], bymonth: [] };
  String(value || "").split(";").forEach(function (part) {
    const eq = part.indexOf("=");
    if (eq < 0) return;
    const key = part.slice(0, eq).trim().toUpperCase();
    const val = part.slice(eq + 1).trim();
    if (key === "FREQ") out.freq = val.toUpperCase();
    else if (key === "INTERVAL") { const n = parseInt(val, 10); if (n > 0) out.interval = n; }
    else if (key === "COUNT") { const n = parseInt(val, 10); if (n > 0) out.count = n; }
    else if (key === "UNTIL") { const dt = parseDateTime(val); if (dt) out.until = dt.date; }
    else if (key === "BYDAY") out.byday = val.split(",").map(function (x) {
      const mm = /([A-Z]{2})$/.exec(x.trim().toUpperCase()); return mm ? mm[1] : null;
    }).filter(Boolean);
    else if (key === "BYMONTHDAY") out.bymonthday = val.split(",").map(function (x) { return parseInt(x, 10); }).filter(function (n) { return n; });
    else if (key === "BYMONTH") out.bymonth = val.split(",").map(function (x) { return parseInt(x, 10); }).filter(function (n) { return n; });
  });
  return out;
}

/** "20261102,20261109T163000Z" → ["2026-11-02", "2026-11-09"] */
function parseDateList(value) {
  return String(value || "").split(",").map(function (x) {
    const dt = parseDateTime(x);
    return dt ? dt.date : null;
  }).filter(Boolean);
}

/** ICS 文本里的 \n \, \; \\ 反转义 */
function unescapeText(value) {
  return String(value || "")
    .replace(/\\n/gi, "\n")
    .replace(/\\r/gi, "\r")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

/* ---------- 整份日历 ---------- */

/**
 * 解析 ICS 文本。
 * 返回 { name, color, events, warnings }；events 为空且一条都没解出来时 name 也可能为 null。
 */
export function parseCalendar(text) {
  const raw = String(text || "");
  if (!/BEGIN:VCALENDAR/i.test(raw)) {
    return { name: null, color: null, events: [], warnings: ["不是有效的 iCalendar 文件（缺少 BEGIN:VCALENDAR）"] };
  }
  const unfolded = raw.replace(/\r\n[ \t]/g, "").replace(/\r?\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);

  const warnings = [];
  const events = [];
  let calName = null;
  let calColor = null;

  let block = null;      // 当前块名：VEVENT / VTIMEZONE / null
  let cur = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.toUpperCase() === "BEGIN:VEVENT") { block = "VEVENT"; cur = {}; continue; }
    if (line.toUpperCase() === "END:VEVENT") {
      const ev = cur && finalizeEvent(cur);
      if (ev) events.push(ev); else if (cur) warnings.push("丢弃一条无法解析的事件（缺 SUMMARY 或 DTSTART）");
      cur = null; block = null;
      if (events.length >= MAX_EVENTS) { warnings.push("事件数超过 " + MAX_EVENTS + "，其余已忽略"); break; }
      continue;
    }
    if (line === "BEGIN:VTIMEZONE") { block = "VTIMEZONE"; continue; }
    if (line === "END:VTIMEZONE") { block = null; continue; }

    const prop = splitProp(line);
    if (!prop) continue;

    if (block === "VEVENT") {
      if (prop.name === "SUMMARY") cur.summary = unescapeText(prop.value);
      else if (prop.name === "DTSTART") cur.dtstart = prop.value;
      else if (prop.name === "DTEND") cur.dtend = prop.value;
      else if (prop.name === "LOCATION") cur.location = unescapeText(prop.value);
      else if (prop.name === "DESCRIPTION") cur.description = unescapeText(prop.value);
      else if (prop.name === "UID") cur.uid = prop.value;
      else if (prop.name === "RRULE") cur.rrule = prop.value;
      else if (prop.name === "EXDATE") cur.exdate = (cur.exdate ? cur.exdate + "," : "") + prop.value;
      else if (prop.name === "RDATE") cur.rdate = (cur.rdate ? cur.rdate + "," : "") + prop.value;
      else if (prop.name === "STATUS") cur.status = prop.value;
      continue;
    }
    if (block) continue;                       // VTIMEZONE 内部的 DTSTART/RRULE 不是事件

    if (prop.name === "X-WR-CALNAME" && !calName) calName = unescapeText(prop.value);
    else if (prop.name === "X-APPLE-CALENDAR-COLOR" && !calColor) calColor = prop.value.trim().toLowerCase();
    else if (prop.name === "SUMMARY" && !calName) calName = unescapeText(prop.value);
  }

  // UID 去重：同一 UID 后出现的覆盖先出现的（iCalCloud 重发布常见）
  const byUid = new Map();
  events.forEach(function (ev) { byUid.set(ev.uid, ev); });
  const deduped = Array.from(byUid.values());
  if (deduped.length !== events.length) warnings.push("有 " + (events.length - deduped.length) + " 条重复 UID 已合并");

  return { name: calName, color: calColor, events: deduped, warnings: warnings };
}

function finalizeEvent(src) {
  const start = parseDateTime(src.dtstart);
  if (!start) return null;
  const title = (src.summary || "").trim();
  if (!title) return null;
  const end = parseDateTime(src.dtend);
  return {
    uid: src.uid || ("ev-" + start.date + "-" + title),
    title: title.slice(0, 120),
    description: src.description || "",
    location: src.location || "",
    status: src.status || "CONFIRMED",
    allDay: !!start.allDay,
    start: start,
    // 没给 DTEND 的：全天算到当天结束，定时算一小时
    end: end ? end.date : start.date,
    endTime: end && end.time ? end.time : (start.allDay ? null : plusHour(start.time)),
    startTime: start.time,
    rrule: src.rrule ? parseRRule(src.rrule) : null,
    exdates: src.exdate ? parseDateList(src.exdate) : [],
    rdates: src.rdate ? parseDateList(src.rdate) : []
  };
}

function plusHour(time) {
  if (!time) return null;
  const h = parseInt(time.slice(0, 2), 10);
  const min = parseInt(time.slice(3, 5), 10);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
  const total = Math.min(h * 60 + min + 60, 24 * 60 - 1);
  return pad2(Math.floor(total / 60)) + ":" + pad2(total % 60);
}

/* ---------- 按天展开 ---------- */

/** 这条事件是否出现在 dateKey 那天。 */
export function eventOccursOn(event, dateKey) {
  if (!event) return false;
  const target = fromKey(dateKey);
  if (!target) return false;
  const first = fromKey(event.start.date);
  if (!first) return false;
  if (event.exdates.indexOf(dateKey) >= 0) return false;
  if (event.rdates.indexOf(dateKey) >= 0) return true;
  if (!event.rrule || !event.rrule.freq) return dateKey === event.start.date;
  const diff = diffDays(first, target);
  if (diff < 0) return false;
  if (event.rrule.until && dateKey > event.rrule.until) return false;
  if (!matchesRule(event, first, target, diff)) return false;
  if (event.rrule.count) return withinCount(event, first, target, dateKey);
  return true;
}

function matchesRule(event, first, target, diff) {
  const rule = event.rrule;
  const interval = rule.interval || 1;
  const wd = weekday(target);
  switch (rule.freq) {
    case "DAILY":
      if (diff % interval !== 0) return false;
      return rule.byday.length ? rule.byday.indexOf(Object.keys(DAY_INDEX).filter(function (k) { return DAY_INDEX[k] === wd; })[0]) >= 0 : true;
    case "WEEKLY": {
      const weeks = Math.floor(diff / 7);
      if (weeks % interval !== 0) return false;
      if (!rule.byday.length) return wd === weekday(first);
      const names = Object.keys(DAY_INDEX).filter(function (k) { return DAY_INDEX[k] === wd; });
      return rule.byday.indexOf(names[0]) >= 0;
    }
    case "MONTHLY": {
      const months = (target.y - first.y) * 12 + (target.m - first.m);
      if (months % interval !== 0) return false;
      if (months < 0) return false;
      if (rule.bymonthday.length) {
        return rule.bymonthday.some(function (d) {
          return d > 0 ? target.d === Math.min(d, daysInMonth(target.y, target.m)) : target.d === daysInMonth(target.y, target.m) + 1 + d;
        });
      }
      return target.d === Math.min(first.d, daysInMonth(target.y, target.m));
    }
    case "YEARLY": {
      const years = target.y - first.y;
      if (years % interval !== 0 || years < 0) return false;
      if (rule.bymonth.length && rule.bymonth.indexOf(target.m) < 0) return false;
      if (rule.bymonthday.length && rule.bymonthday.indexOf(target.d) < 0) return false;
      if (!rule.bymonth.length && !rule.bymonthday.length) return target.m === first.m && target.d === first.d;
      return true;
    }
    default:
      return dateKey === event.start.date;
  }
}

/** COUNT 限制：从起始日往后逐次推进，数到目标日为止（有上限保护）。 */
function withinCount(event, first, target, dateKey) {
  let seen = 0;
  let cursor = first;
  const rule = event.rrule;
  for (let guard = 0; guard < COUNT_SCAN_CAP; guard += 1) {
    const key = toKey(cursor);
    if (key > dateKey) break;
    const diff = diffDays(first, cursor);
    if (event.exdates.indexOf(key) < 0 && (diff === 0 || matchesRule(event, first, cursor, diff))) {
      seen += 1;
      if (key === dateKey) return seen <= rule.count;
    }
    cursor = rule.freq === "MONTHLY" ? addMonths(cursor, 1) : addDays(cursor, 1);
  }
  return toKey(first) === dateKey;   // 起始日本身一定算第一次
}

/** 把某天的事件实例转成「计划形状」，好复用现有排序/泳道/时间轴逻辑。 */
export function toPlanLike(event, dateKey, calendar) {
  return {
    id: "cal:" + (calendar ? calendar.id : "x") + ":" + event.uid + ":" + dateKey,
    title: event.title,
    date: dateKey,
    start: event.allDay ? "00:00" : (event.startTime || "00:00"),
    end: event.allDay ? "23:59" : (event.endTime || event.startTime || "00:00"),
    priority: "medium",
    status: "todo",
    repeat: "none",
    repeatUntil: null,
    overrides: {},
    allDay: !!event.allDay,
    location: event.location || "",
    description: event.description || "",
    kind: "calendar-event",
    calendarId: calendar ? calendar.id : null,
    calendarName: calendar ? calendar.name : null,
    calendarColor: calendar ? calendar.color : null
  };
}

/**
 * 把事件在 [from, to] 这段日期里展开成「一天一行」的扁平记录。
 * 与既有 Calendars.json 的形状保持一致（date/start/end/isAllDay…），
 * 这样旧数据能直接读，日程表也只用按日期过滤就能取用。
 */
export function materializeEvents(events, options) {
  const opts = options || {};
  const from = opts.from || opts.to;
  const to = opts.to || opts.from;
  const cap = opts.cap || 20000;
  const start = fromKey(from);
  const end = fromKey(to);
  if (!start || !end) return [];
  const rows = [];
  (events || []).forEach(function (event) {
    let cursor = fromKey(event.start.date);
    if (!cursor) return;
    if (diffDays(start, cursor) < 0) cursor = start;
    const first = fromKey(event.start.date);
    for (let guard = 0; guard < 4000 && rows.length < cap; guard += 1) {
      const key = toKey(cursor);
      if (key > to) break;
      if (diffDays(first, cursor) >= 0 && eventOccursOn(event, key)) {
        rows.push({
          id: "evt-" + rows.length + "-" + Math.random().toString(36).slice(2, 7),
          uid: event.uid,
          title: event.title,
          summary: event.title,
          date: key,
          start: event.allDay ? "00:00" : (event.startTime || "00:00"),
          end: event.allDay ? "23:59" : (event.endTime || event.startTime || "00:00"),
          allDay: !!event.allDay,
          isAllDay: !!event.allDay,
          location: event.location || "",
          description: event.description || ""
        });
      }
      cursor = addDays(cursor, 1);
    }
  });
  rows.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.start < b.start ? -1 : a.start > b.start ? 1 : 0;
  });
  return rows;
}

/** 展开范围：起点回看一年，终点取「一年后」与「所有 UNTIL 里最晚者」的较大值，避免学期末就断掉。 */
export function expansionWindow(now, events) {
  const base = now || new Date();
  const fromKeyStr = base.getFullYear() + "-" + pad2(base.getMonth() + 1) + "-" + pad2(base.getDate());
  const fromP = { y: base.getFullYear(), m: base.getMonth() + 1, d: base.getDate() };
  const from = toKey(addMonths(fromP, -12));
  let to = toKey(addMonths({ y: base.getFullYear() + 1, m: base.getMonth() + 1, d: base.getDate() }, 0));
  (events || []).forEach(function (e) {
    if (e.rrule && e.rrule.until && e.rrule.until > to) to = e.rrule.until;
    if (e.start && e.start.date > to) to = e.start.date;
  });
  return { from: from, to: to, today: fromKeyStr };
}
