/** 页头工具区：日历管理 + 新增计划。主题跟随系统，无手动切换。 */
import { el, frag, icon } from "../dom.js";

export function renderTools(ctx) {
  const cals = ctx.calendars ? ctx.calendars.list : [];
  const shown = cals.filter(function (c) { return c.enabled; }).length;
  return frag([
    el("button", {
      class: "btn btn--ghost",
      attrs: {
        type: "button",
        title: cals.length ? "日历管理：" + cals.length + " 个日历，显示 " + shown + " 个" : "日历管理：还没有日历",
        "aria-label": "打开日历管理"
      },
      data: { action: "open-calendar", focusKey: "calendar" }
    }, [
      icon("calendar", { size: 16 }),
      el("span", { class: "btn__label", text: cals.length ? "日历 " + shown + "/" + cals.length : "日历" })
    ]),
    el("button", {
      class: "btn btn--primary",
      attrs: { type: "button", "aria-keyshortcuts": "N" },
      data: { action: "new-plan", focusKey: "new" }
    }, [
      icon("plus", { size: 16, weight: 2.5 }),
      el("span", { class: "btn__label", text: "新增计划" })
    ])
  ]);
}
