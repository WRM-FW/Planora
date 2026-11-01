/** 页头工具区：主题换色 + 新增计划。 */
import { THEME_LABEL } from "../../config.js";
import { el, frag, icon } from "../dom.js";

export function renderTools(ctx) {
  const preference = ctx.view.theme;
  const label = THEME_LABEL[preference] || "跟随系统";
  const resolved = ctx.theme;
  const cals = ctx.calendars ? ctx.calendars.list : [];
  const shown = cals.filter(function (c) { return c.enabled; }).length;
  return frag([
    el("button", {
      class: "btn btn--ghost",
      attrs: {
        type: "button",
        title: "主题：" + label + "（点击切换）",
        "aria-label": "切换主题，当前" + label
      },
      data: { action: "cycle-theme", focusKey: "theme", theme: preference }
    }, [
      icon(resolved === "night" ? "moon" : "sun", { size: 16 }),
      el("span", { class: "btn__label", text: label })
    ]),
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
