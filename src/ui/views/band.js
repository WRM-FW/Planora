/**
 * 信息带（对应海报底部的深色信息条）：日期导航 + 日跳转 + 筛选。
 * 信息顺序刻意做成「先定位哪天，再决定看什么」。
 * 逐日计数与跳转在下方 7 天总览的列头上，这里不再重复摆一排票根。
 */
import { FILTERS } from "../../config.js";
import { dayNumber, monthNumber, relativeDayLabel, weekdayLabel } from "../../domain/datetime.js";
import { el, icon } from "../dom.js";

function navButton(action, focusKey, label, iconName) {
  return el("button", {
    class: "btn btn--ink btn--icon",
    attrs: { type: "button", "aria-label": label, title: label },
    data: { action: action, focusKey: focusKey }
  }, [icon(iconName, { size: 18, weight: 2.5 })]);
}

export function renderBand(ctx) {
  const dateKey = ctx.dateKey;
  const relative = relativeDayLabel(dateKey, ctx.todayKey);

  const datestamp = el("div", { class: "datestamp" }, [
    el("span", { class: "datestamp__day", text: dayNumber(dateKey) }),
    el("span", { class: "datestamp__meta" }, [
      el("span", { class: "datestamp__month", text: monthNumber(dateKey) + "月" }),
      el("span", { class: "datestamp__weekday", text: weekdayLabel(dateKey) })
    ])
  ]);

  const nav = el("div", { class: "datenav" }, [
    navButton("prev-day", "prev", "前一天", "chevron-left"),
    datestamp,
    navButton("next-day", "next", "后一天", "chevron-right"),
    el("button", {
      class: "btn btn--ink btn--sm",
      attrs: { type: "button" },
      data: { action: "today", focusKey: "today" }
    }, [relative === "今天" ? "已是今天" : "回到今天"])
  ]);

  const jump = el("label", { class: "jump" }, [
    el("span", { class: "jump__label", text: "跳转日期" }),
    el("input", {
      class: "input input--date",
      attrs: { type: "date", value: dateKey, "aria-label": "选择要查看的日期" },
      data: { action: "jump-date", focusKey: "jump" }
    })
  ]);

  const filters = el("nav", { class: "filters", attrs: { "aria-label": "按状态筛选" } },
    FILTERS.map(function (filter) {
      const active = ctx.view.filter === filter.id;
      const count = ctx.counts ? ctx.counts[filter.id] : 0;
      return el("button", {
        class: "filter" + (active ? " is-active" : ""),
        attrs: { type: "button", "aria-pressed": active ? "true" : "false" },
        data: { action: "set-filter", filter: filter.id, focusKey: "filter-" + filter.id }
      }, [
        el("span", { class: "filter__label", text: filter.label }),
        el("span", { class: "filter__count", text: String(count) })
      ]);
    }));

  return el("div", { class: "band__rows" }, [
    el("div", { class: "band__row band__row--main" }, [nav, jump, filters])
  ]);
}
