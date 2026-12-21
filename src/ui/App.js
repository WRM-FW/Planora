/**
 * 控制器：把「状态 → 视图模型 → 视图」串起来，并处理所有交互。
 * 它不实现业务规则（在 domain 层），也不直接写存储（在 data 层）。
 */
import { createPlanStore } from "../data/planStore.js";
import { CALENDAR_REFRESH_MS } from "../config.js";
import { createViewState, resolveTheme, nextTheme } from "../state/viewState.js";
import { serializeArchive, parseArchive } from "../data/archive.js";
import { buildDayView, buildSevenDayView } from "../domain/schedule.js";
import { isValidDateKey, todayKey } from "../domain/datetime.js";
import { captureFocusKey, replace, restoreFocus } from "./dom.js";
import { renderTools } from "./views/tools.js";
import { renderBand } from "./views/band.js";
import { renderSummary } from "./views/summary.js";
import { renderTimeline } from "./views/timeline.js";
import { renderLedger } from "./views/planList.js";
import { renderWeek } from "./views/weekList.js";
import { renderColophon } from "./views/colophon.js";
import { createPlanDialog, suggestSlot } from "./views/planDialog.js";
import { renderSticky, captureStickyCaret, restoreStickyCaret } from "./views/sticky.js";
import { createWasteDialog } from "./views/wasteDialog.js";
import { createCalendarDialog } from "./views/calendarDialog.js";
import { inkFor } from "../domain/note.js";

const REGION_IDS = ["tools", "band", "summary", "week", "rail", "ledger", "colophon", "sticky"];
const NOTICE_MS = 6000;

export function createApp(options) {
  const opts = options || {};
  const doc = opts.document || document;
  const win = opts.window || (typeof window !== "undefined" ? window : null);
  const clock = opts.now || function () { return new Date(); };

  const store = opts.store || createPlanStore({ storage: opts.storage, now: clock });
  const viewState = opts.viewState || createViewState({ storage: opts.storage, now: clock });

  const regions = {};
  REGION_IDS.forEach(function (id) { regions[id] = doc.getElementById(id); });
  const missing = REGION_IDS.filter(function (id) { return !regions[id]; });
  if (missing.length) throw new Error("缺少页面区域: " + missing.join(", "));
  const dialogRoot = doc.getElementById("dialog-root") || doc.body;

  const noteStore = opts.noteStore || null;
  const calendarStore = opts.calendarStore || null;
  let calendarBusy = false;
  const wasteDialog = createWasteDialog({
    document: doc,
    onAction: function (action, id) { handleWasteAction(action, id); }
  });
  const calendarDialog = createCalendarDialog({
    document: doc,
    store: calendarStore,
    onBusy: function (busy) { calendarBusy = !!busy; render(); },
    onFeedback: function (text) { setNotice(text); }
  });

  let pendingDelete = null;
  let notice = null;
  let noticeTimer = null;
  let tickTimer = null;
  let calendarTimer = null;

  const dialog = createPlanDialog({ document: doc, onSubmit: savePlan });

  /* ---------- 视图模型 ---------- */

  function prefersDark() {
    if (!win || typeof win.matchMedia !== "function") return false;
    return !!win.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function buildContext() {
    const view = viewState.get();
    const plans = store.getPlans();
    const now = clock();
    // 外部事件按天取一次缓存住：单日视图和 7 天总览共用，不重复扫日历。
    const eventCache = {};
    function eventsForDate(dateKey) {
      if (!(dateKey in eventCache)) {
        eventCache[dateKey] = calendarStore ? calendarStore.occurrencesOn(dateKey) : [];
      }
      return eventCache[dateKey];
    }
    const dayView = buildDayView({
      plans: plans, events: eventsForDate(view.date), dateKey: view.date, filter: view.filter, now: now
    });
    // 启动时 view.date 就是今天，总览即昨天、当天与未来 5 天；换焦点日窗口跟着平移。
    const week = buildSevenDayView({
      plans: plans, anchorDateKey: view.date, filter: view.filter, now: now, eventsForDate: eventsForDate
    });
    return Object.assign({}, dayView, {
      view: view,
      theme: resolveTheme(view.theme, prefersDark()),
      week: week,
      pendingDelete: pendingDelete,
      persistent: store.isPersistent(),
      storage: opts.status ? opts.status.get() : null,
      notice: notice,
      totalPlans: plans.length,
      sticky: noteStore ? noteStore.get() : null,
      calendars: calendarStore ? { list: calendarStore.list(), busy: calendarBusy } : null
    });
  }

  function render() {
    const focusKey = captureFocusKey();
    const caret = noteStore ? captureStickyCaret(doc) : null;
    const ctx = buildContext();
    doc.documentElement.dataset.theme = ctx.theme;
    doc.documentElement.dataset.themePreference = ctx.view.theme;
    replace(regions.tools, renderTools(ctx));
    replace(regions.band, renderBand(ctx));
    replace(regions.summary, renderSummary(ctx));
    replace(regions.week, renderWeek(ctx));
    replace(regions.rail, renderTimeline(ctx));
    replace(regions.ledger, renderLedger(ctx));
    replace(regions.colophon, renderColophon(ctx));
    if (noteStore) replace(regions.sticky, renderSticky(ctx));
    if (wasteDialog.isOpen()) wasteDialog.refresh(noteStore.get().waste);
    if (caret) restoreStickyCaret(doc, caret);
    else if (focusKey) restoreFocus(doc, focusKey);
  }

  function setNotice(text) {
    notice = text;
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () {
      notice = null;
      noticeTimer = null;
      render();
    }, NOTICE_MS);
    render();
  }

  /* ---------- 交互 ---------- */

  function savePlan(values, planId) {
    if (planId) {
      store.update(planId, values);
      setNotice("已保存修改");
    } else {
      store.add(values);
      setNotice("已新增一条计划");
    }
  }

  function openDialog(plan, dateKey) {
    const slot = suggestSlot(clock());
    dialog.openFor(plan, {
      date: isValidDateKey(dateKey) ? dateKey : viewState.getDate(),
      start: slot.start,
      end: slot.end
    });
  }

  // 总览里的条目带自己的日期；单日清单里也一样。没带才回落到焦点日。
  function actionDate(node) {
    return node && isValidDateKey(node.dataset.date) ? node.dataset.date : viewState.getDate();
  }

  function exportArchive() {
    const plans = store.getPlans();
    const blob = new Blob([serializeArchive(plans)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = doc.createElement("a");
    link.href = url;
    link.download = "planora-" + todayKey(clock()) + ".json";
    doc.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    setNotice("已导出 " + plans.length + " 条计划");
  }

  function importArchive(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () {
      const result = parseArchive(String(reader.result || ""));
      if (!result.ok) {
        setNotice("导入失败：" + result.error);
        return;
      }
      // 按 id 合并：同 id 覆盖，新 id 追加 —— 恢复备份不会误删现有计划。
      const byId = new Map();
      store.getPlans().forEach(function (plan) { byId.set(plan.id, plan); });
      let added = 0;
      let updated = 0;
      result.plans.forEach(function (plan) {
        if (byId.has(plan.id)) updated += 1;
        else added += 1;
        byId.set(plan.id, plan);
      });
      store.replaceAll(Array.from(byId.values()));
      setNotice("导入完成：新增 " + added + " 条，覆盖 " + updated + " 条");
    };
    reader.readAsText(file);
  }

  /* ---------- 便利贴 ---------- */

  // 撕下的「飞入纸篓」动画：克隆一张便签做固定定位幽灵，飞向右下角的废纸篓按钮后消失。
  function flyToBasket(sourceEl) {
    if (!sourceEl || !sourceEl.getBoundingClientRect || !win || !win.requestAnimationFrame) return;
    const basket = regions.sticky && regions.sticky.querySelector('[data-action="open-waste"]');
    const from = sourceEl.getBoundingClientRect();
    const to = basket ? basket.getBoundingClientRect() : { left: from.right, top: from.bottom, width: 0, height: 0 };
    const ghost = sourceEl.cloneNode(true);
    ghost.setAttribute("aria-hidden", "true");
    ghost.style.position = "fixed";
    ghost.style.left = from.left + "px";
    ghost.style.top = from.top + "px";
    ghost.style.width = from.width + "px";
    ghost.style.height = from.height + "px";
    ghost.style.margin = "0";
    ghost.style.zIndex = "999";
    ghost.style.pointerEvents = "none";
    ghost.classList.add("note--ghost");
    doc.body.appendChild(ghost);
    const dx = (to.left + to.width / 2) - (from.left + from.width / 2);
    const dy = (to.top + to.height / 2) - (from.top + from.height / 2);
    win.requestAnimationFrame(function () {
      ghost.style.transform = "translate(" + dx + "px," + dy + "px) rotate(28deg) scale(0.12)";
      ghost.style.opacity = "0";
    });
    setTimeout(function () { if (ghost.parentNode) ghost.parentNode.removeChild(ghost); }, 520);
  }

  function tearCurrentNote(id) {
    if (!noteStore) return;
    const card = regions.sticky ? regions.sticky.querySelector('.note[data-id="' + id + '"]') : null;
    flyToBasket(card);
    noteStore.tear(id);   // 撕下动画 + 废纸篓角标已经给出反馈，不再显示文字提示
  }

  function handleWasteAction(action, id) {
    if (!noteStore) return;
    if (action === "waste-restore") { noteStore.restore(id); }
    else if (action === "waste-purge") { noteStore.purge(id); }
    else if (action === "waste-empty") { noteStore.emptyWaste(); }
  }

  const actions = {
    "prev-day": function () { viewState.step(-1); },
    "next-day": function () { viewState.step(1); },
    "today": function () { viewState.today(); },
    "goto-date": function (node) { viewState.setDate(node.dataset.date); },
    "set-filter": function (node) { viewState.setFilter(node.dataset.filter); },
    "cycle-theme": function () { viewState.setTheme(nextTheme(viewState.getTheme())); },
    "new-plan": function (node) { openDialog(null, node.dataset.date); },
    "edit-plan": function (node) {
      const plan = store.find(node.dataset.id);
      if (plan) openDialog(plan);
    },
    "toggle-done": function (node) { store.toggleDone(node.dataset.id, actionDate(node)); },
    "cycle-status": function (node) { store.cycleStatus(node.dataset.id, actionDate(node)); },
    "request-delete": function (node) { pendingDelete = node.dataset.id; render(); },
    "cancel-delete": function () { pendingDelete = null; render(); },
    "confirm-delete": function (node) {
      store.remove(node.dataset.id);
      pendingDelete = null;
    },
    "export-data": function () { exportArchive(); },
    "tear-note": function (node) { tearCurrentNote(node.dataset.id); },
    "close-note": function (node) { if (noteStore) noteStore.tear(node.dataset.id); },
    "select-note": function (node) { if (noteStore) noteStore.select(node.dataset.id); },
    "add-note": function () { if (noteStore) noteStore.addBlank(); },
    "set-note-color": function (node) {
      if (!noteStore) return;
      const snap = noteStore.get();
      noteStore.setColor(snap.currentId, node.dataset.color);
    },
    "open-waste": function () { if (noteStore) wasteDialog.open(noteStore.get().waste); },
    "open-calendar": function () { if (calendarStore) calendarDialog.open(); }
  };

  function onClick(event) {
    const node = event.target && event.target.closest ? event.target.closest("[data-action]") : null;
    if (!node) return;
    const action = node.dataset.action;
    if (action === "import-file") return;
    const handler = actions[action];
    if (!handler) return;
    event.preventDefault();
    handler(node, event);
  }

  function onChange(event) {
    const node = event.target;
    if (!node || !node.dataset) return;
    if (node.dataset.action === "jump-date") {
      if (isValidDateKey(node.value)) viewState.setDate(node.value);
      else node.value = viewState.getDate();
    } else if (node.dataset.action === "import-file") {
      importArchive(node.files && node.files[0]);
      node.value = "";
    } else if (node.dataset.action === "note-color-custom") {
      if (noteStore) noteStore.setColor(noteStore.get().currentId, node.value);
    }
  }

  // 便利贴正文：打字即时写穿到存储，但不触发重画（否则会打断光标）。
  function onNoteInput(event) {
    const node = event.target;
    if (!node || !node.dataset || node.dataset.action !== "note-text") return;
    if (noteStore) noteStore.setText(node.dataset.id, node.value);
  }

  function onKeydown(event) {
    if (dialog.isOpen()) return;
    const target = event.target;
    const tag = target && target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (target && target.isContentEditable)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "ArrowLeft") { event.preventDefault(); viewState.step(-1); }
    else if (event.key === "ArrowRight") { event.preventDefault(); viewState.step(1); }
    else if (event.key === "t" || event.key === "T") { viewState.today(); }
    else if (event.key === "n" || event.key === "N") { event.preventDefault(); openDialog(null); }
  }

  function start() {
    dialogRoot.appendChild(dialog.element);
    if (noteStore) dialogRoot.appendChild(wasteDialog.element);
    if (calendarStore) dialogRoot.appendChild(calendarDialog.element);

    const media = win && typeof win.matchMedia === "function"
      ? win.matchMedia("(prefers-color-scheme: dark)")
      : null;
    if (media) {
      const onMediaChange = function () { if (viewState.getTheme() === "auto") render(); };
      if (typeof media.addEventListener === "function") media.addEventListener("change", onMediaChange);
      else if (typeof media.addListener === "function") media.addListener(onMediaChange);
    }

    store.subscribe(function () { pendingDelete = null; render(); });
    viewState.subscribe(function () { pendingDelete = null; render(); });
    if (noteStore) noteStore.subscribe(function () { render(); });
    if (calendarStore) calendarStore.subscribe(function () {
      if (calendarDialog.isOpen()) calendarDialog.refresh();
      render();
    });
  // 数据保存状态变化时重画页脚（保存中 / 已保存 / 保存失败）
  if (opts.status && typeof opts.status.subscribe === "function") {
    opts.status.subscribe(function () { render(); });
  }

    doc.addEventListener("click", onClick);
    doc.addEventListener("change", onChange);
    doc.addEventListener("input", onNoteInput);
    doc.addEventListener("keydown", onKeydown);
    doc.addEventListener("visibilitychange", function () {
      if (!doc.hidden) render();
    });

    render();
    // 每分钟重画一次，「现在」提示与进行中高亮会自己跟上时间。
    tickTimer = setInterval(function () { render(); }, 60000);
    // 定期补抓订阅（只刷过期的）；窗口关了就随进程一起停，不留后台。
    if (calendarStore) {
      calendarTimer = setInterval(function () {
        calendarStore.refreshAll(true).then(function (r) {
          if (r && r.attempted) setNotice("日历自动刷新：成功 " + r.ok + " 个" + (r.failed ? "，失败 " + r.failed + " 个" : ""));
        });
      }, CALENDAR_REFRESH_MS);
    }
    return api;
  }

  function stop() {
    if (tickTimer) clearInterval(tickTimer);
    if (calendarTimer) clearInterval(calendarTimer);
    if (noticeTimer) clearTimeout(noticeTimer);
    doc.removeEventListener("click", onClick);
    doc.removeEventListener("change", onChange);
    doc.removeEventListener("input", onNoteInput);
    doc.removeEventListener("keydown", onKeydown);
  }

  const api = {
    start: start,
    stop: stop,
    render: render,
    store: store,
    viewState: viewState,
    noteStore: noteStore,
    calendarStore: calendarStore,
    dialog: dialog,
    wasteDialog: wasteDialog,
    calendarDialog: calendarDialog
  };
  return api;
}
