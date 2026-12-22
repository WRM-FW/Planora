/**
 * 7 天日程总览：启动时直接摆出昨天、当天与未来 5 天的全部日程，不用逐天点。
 * 每列一天：列头点一下把那天设为焦点日（下方时间轴/清单跟着切），
 * 列里的计划可直接勾选完成、点标题编辑；外部日历事件只读混排。
 * 勾选按条目自己的 dateKey 生效 —— 重复计划在总览里改的是那一天，不是焦点日。
 */
import { dayNumber, formatDateLabel, formatMonthDay, weekdayLabel } from "../../domain/datetime.js";
import { el, icon } from "../dom.js";

function dayHead(day) {
  const label = day.relativeLabel || weekdayLabel(day.dateKey);
  const count = day.stats.total ? day.stats.done + "/" + day.stats.total : "空";
  return el("button", {
    class: "week__head",
    attrs: {
      type: "button",
      "aria-label": label + " " + formatDateLabel(day.dateKey) + "，" + day.stats.total + " 条计划，设为焦点日",
      "aria-current": day.isToday ? "date" : null
    },
    data: { action: "goto-date", date: day.dateKey, focusKey: "week-head-" + day.dateKey }
  }, [
    el("span", { class: "week__rel", text: label }),
    el("span", { class: "week__daynum", text: dayNumber(day.dateKey) }),
    el("span", { class: "week__datemeta", text: formatMonthDay(day.dateKey) + " · " + weekdayLabel(day.dateKey) }),
    el("span", { class: "week__count", text: count })
  ]);
}

function stampButton(item) {
  const pressed = item.status === "done";
  return el("button", {
    class: "week__stamp" + (pressed ? " is-pressed" : ""),
    attrs: {
      type: "button",
      "aria-pressed": pressed ? "true" : "false",
      "aria-label": (pressed ? "取消完成：" : "标记完成：") + item.plan.title,
      title: pressed ? "取消完成" : "标记完成"
    },
    data: {
      action: "toggle-done",
      id: item.plan.id,
      date: item.dateKey,
      focusKey: "week-stamp-" + item.dateKey + "-" + item.plan.id
    }
  }, [pressed ? icon("check", { size: 12, weight: 3 }) : null]);
}

function planRow(item) {
  const plan = item.plan;
  const classes = ["week__item", "pr-" + plan.priority];
  if (item.isDone) classes.push("is-done");
  if (item.isNow) classes.push("is-now");
  if (item.isPast) classes.push("is-past");

  const meta = [];
  if (item.isNow) meta.push("进行中");

  return el("li", { class: classes.join(" ") }, [
    stampButton(item),
    el("button", {
      class: "week__main",
      attrs: {
        type: "button",
        "aria-label": "编辑：" + plan.title + "（" + plan.start + " – " + plan.end + "）",
        title: "编辑"
      },
      data: {
        action: "edit-plan",
        id: plan.id,
        date: item.dateKey,
        focusKey: "week-edit-" + item.dateKey + "-" + plan.id
      }
    }, [
      el("span", { class: "week__title", text: plan.title }),
      el("span", { class: "week__time", text: plan.start + " – " + plan.end + (meta.length ? " · " + meta.join(" · ") : "") })
    ])
  ]);
}

function eventRow(item) {
  const plan = item.plan;
  const classes = ["week__item", "week__item--event"];
  if (item.isNow) classes.push("is-now");
  if (item.isPast) classes.push("is-past");
  const meta = [plan.calendarName || "外部日历"];
  if (plan.location) meta.push(plan.location);
  return el("li", {
    class: classes.join(" "),
    attrs: { style: "--ev-color:" + (plan.calendarColor || "var(--ink-sky)") }
  }, [
    el("span", { class: "week__eventmark", attrs: { "aria-hidden": "true", title: "来自外部日历" } },
      [icon("clock", { size: 12 })]),
    el("div", { class: "week__main week__main--readonly" }, [
      el("span", { class: "week__title", text: plan.title }),
      el("span", { class: "week__time", text: plan.start + " – " + plan.end + (meta.length ? " · " + meta.join(" · ") : "") })
    ])
  ]);
}

function dayColumn(day, ctx) {
  const classes = ["week__day"];
  if (day.isToday) classes.push("is-today");
  if (day.isAnchor) classes.push("is-anchor");
  if (day.isPastDay) classes.push("is-pastday");
  if (day.stats.total > 0 && day.stats.done === day.stats.total) classes.push("is-complete");

  let body;
  if (day.items.length) {
    body = el("ul", { class: "week__items" }, day.items.map(function (item) {
      return item.isEvent ? eventRow(item) : planRow(item);
    }));
  } else {
    body = el("p", {
      class: "week__empty",
      text: day.hasPlans && ctx.view.filter !== "all" ? "这个筛选下没有计划" : "无安排"
    });
  }

  return el("article", { class: classes.join(" "), attrs: { "aria-label": formatDateLabel(day.dateKey) } }, [
    dayHead(day),
    body
  ]);
}

function weekNavButton(action, label, focusKey) {
  return el("button", {
    class: "btn btn--sm week__nav",
    attrs: { type: "button", "aria-label": label, title: label + "（Shift + 方向键）" },
    data: { action: action, focusKey: focusKey }
  }, [el("span", { text: action === "prev-week" ? "<<" : ">>" })]);
}

export function renderWeek(ctx) {
  const week = ctx.week;
  const parts = [
    formatMonthDay(week.startDateKey) + " – " + formatMonthDay(week.endDateKey),
    week.stats.done + "/" + week.stats.total + " 已完成"
  ];
  if (week.eventTotal) parts.push("日历事件 " + week.eventTotal + " 条");
  if (ctx.view.filter !== "all") parts.push("筛选后 " + week.visibleTotal + " 条");

  return el("section", { class: "panel panel--week" }, [
    el("header", { class: "panel__head" }, [
      el("h2", { class: "panel__title", text: "七天日程" }),
      el("span", { class: "panel__meta", text: parts.join(" · ") }),
      el("div", { class: "week__navs" }, [
        weekNavButton("prev-week", "上一个七天", "prev-week"),
        weekNavButton("next-week", "下一个七天", "next-week")
      ])
    ]),
    el("div", { class: "week__grid" }, week.days.map(function (day) {
      return dayColumn(day, ctx);
    }))
  ]);
}
