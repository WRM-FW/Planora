/**
 * 日历管理弹窗：多订阅 / 多导入日历的集中管理。
 * 每张日历可改名、开关显示、手动刷新、删除（删除要二次确认，防误删）。
 * 用原生 <dialog>，焦点陷阱与 Esc 关闭交给浏览器；风格沿用丝印那套硬边 + 套印阴影。
 */
import { el, icon } from "../dom.js";

function formatWhen(iso) {
  if (!iso) return "从未同步";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "从未同步";
  const p = function (n) { return (n < 10 ? "0" : "") + n; };
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

function sourceLabel(cal) {
  if (cal.type === "ics") return "本地导入" + (cal.fileName ? " · " + cal.fileName : "");
  let host = cal.url || "";
  const m = /^[a-z]+:\/\/([^/]+)/i.exec(host);
  return "订阅" + (m ? " · " + m[1] : "");
}

export function createCalendarDialog(options) {
  const opts = options || {};
  const doc = opts.document || document;
  const store = opts.store;
  const onBusy = opts.onBusy || function () {};
  const feedback = opts.onFeedback || function () {};

  let pendingDeleteId = null;
  let renamingId = null;

  const list = el("div", { class: "cal__list" });
  const empty = el("p", { class: "cal__empty", text: "还没有日历。添加一个 webcal 订阅地址，或导入本地的 .ics 文件。" });
  const note = el("p", { class: "cal__note", attrs: { role: "status" } });

  const urlInput = el("input", { class: "input", attrs: { type: "text", placeholder: "webcal://… 或 https://…", "aria-label": "订阅地址", autocomplete: "off" } });
  const nameInput = el("input", { class: "input", attrs: { type: "text", placeholder: "日历名称（可留空，用源里的名字）", "aria-label": "日历名称", autocomplete: "off" } });
  const addBtn = el("button", { class: "btn btn--primary", attrs: { type: "button" } }, [icon("plus", { size: 15 }), el("span", { text: "添加订阅" })]);
  const fileInput = el("input", { class: "visually-hidden", attrs: { type: "file", id: "cal-import-file", accept: ".ics,text/calendar" } });
  const importBtn = el("label", { class: "btn btn--ghost", attrs: { for: "cal-import-file", title: "导入本地 .ics 日历文件" } }, [icon("download", { size: 15 }), el("span", { text: "导入 ICS" })]);

  const closeBtn = el("button", { class: "dialog__close", attrs: { type: "button", "aria-label": "关闭" } }, [icon("close", { size: 16, weight: 2.5 })]);

  const form = el("div", { class: "dialog__form cal" }, [
    el("header", { class: "dialog__band" }, [
      el("h2", { class: "dialog__title", text: "日历管理" }),
      el("p", { class: "dialog__hint", text: "订阅与导入的日历只显示在这里勾选的那几个；关闭显示不会删除数据。" }),
      closeBtn
    ]),
    el("div", { class: "dialog__body" }, [
      el("div", { class: "cal__add" }, [
        el("div", { class: "cal__addrow" }, [urlInput, nameInput]),
        el("div", { class: "cal__addactions" }, [addBtn, importBtn, fileInput])
      ]),
      list,
      empty
    ]),
    el("footer", { class: "dialog__foot" }, [
      note,
      el("div", { class: "dialog__buttons" }, [
        el("button", { class: "btn btn--ghost", attrs: { type: "button" }, data: { action: "cal-close" } }, ["关闭"])
      ])
    ])
  ]);

  const dialog = el("dialog", { class: "dialog", id: "calendar-dialog" }, [form]);

  function say(text) {
    note.textContent = text || "";
    feedback(text || "");
  }

  function row(cal) {
    const chip = el("span", { class: "cal__chip", attrs: { "aria-hidden": "true", style: "background:" + (cal.color || "var(--ink-sky)") } });

    const toggle = el("input", {
      class: "check__box",
      id: "cal-vis-" + cal.id,
      attrs: { type: "checkbox", checked: cal.enabled ? true : null, "aria-label": "在日程表中显示 " + cal.name }
    });
    toggle.addEventListener("change", function () {
      store.setEnabled(cal.id, toggle.checked);
      say((toggle.checked ? "已显示「" : "已隐藏「") + cal.name + "」");
    });

    const title = renamingId === cal.id
      ? (function () {
        const input = el("input", { class: "input cal__rename", attrs: { type: "text", value: cal.name, maxlength: "60", "aria-label": "日历名称" } });
        input.addEventListener("keydown", function (e) {
          if (e.key === "Enter") { e.preventDefault(); commitRename(cal.id, input.value); }
          else if (e.key === "Escape") { renamingId = null; render(); }
        });
        input.addEventListener("blur", function () { commitRename(cal.id, input.value); });
        setTimeout(function () { try { input.focus(); input.select(); } catch (e) { } }, 0);
        return input;
      })()
      : el("span", { class: "cal__name", text: cal.name });

    const statusLine = cal.lastStatus === "error"
      ? el("span", { class: "cal__status is-error", text: "同步失败：" + (cal.lastError || "未知错误") })
      : el("span", { class: "cal__status", text: formatWhen(cal.lastUpdated) + " · " + cal.eventCount + " 条" });

    const ops = [
      el("button", { class: "btn btn--sm btn--ghost", attrs: { type: "button", title: "改名" }, data: { action: "cal-rename", id: cal.id } }, ["改名"]),
      cal.type === "webcal"
        ? el("button", { class: "btn btn--sm btn--ghost", attrs: { type: "button", title: "重新抓取这个订阅" }, data: { action: "cal-refresh", id: cal.id } }, ["刷新"])
        : null,
      el("button", { class: "btn btn--sm btn--danger", attrs: { type: "button", title: "删除这个日历" }, data: { action: "cal-ask-delete", id: cal.id } }, [icon("trash", { size: 14 })])
    ];

    if (pendingDeleteId === cal.id) {
      ops.length = 0;
      ops.push(
        el("span", { class: "confirm__text", text: "删除「" + cal.name + "」？" }),
        el("button", { class: "btn btn--sm btn--ghost", attrs: { type: "button" }, data: { action: "cal-cancel-delete" } }, ["取消"]),
        el("button", { class: "btn btn--sm btn--danger", attrs: { type: "button" }, data: { action: "cal-confirm-delete", id: cal.id } }, ["确认删除"])
      );
    }

    return el("div", { class: "cal__item" + (cal.enabled ? "" : " is-hidden-cal") }, [
      chip,
      el("div", { class: "cal__body" }, [
        el("div", { class: "cal__titlerow" }, [
          title,
          el("span", { class: "badge badge--type", text: cal.type === "ics" ? "导入" : "订阅" })
        ]),
        el("p", { class: "cal__source", text: sourceLabel(cal) }),
        statusLine
      ]),
      el("label", { class: "cal__vis", attrs: { for: "cal-vis-" + cal.id } }, [toggle, el("span", { class: "cal__vistext", text: "显示" })]),
      el("div", { class: "cal__ops" }, ops)
    ]);
  }

  function commitRename(id, value) {
    if (renamingId !== id) return;
    renamingId = null;
    const clean = String(value || "").trim();
    if (clean && store.rename(id, clean)) say("已改名");
    else render();
  }

  function render() {
    const calendars = store ? store.list() : [];
    while (list.firstChild) list.removeChild(list.firstChild);
    list.hidden = calendars.length === 0;
    empty.hidden = calendars.length > 0;
    calendars.forEach(function (cal) { list.appendChild(row(cal)); });
  }

  function setBusy(busy) {
    addBtn.disabled = !!busy;
    importBtn.classList.toggle("is-busy", !!busy);
    onBusy(!!busy);
  }

  function doAdd() {
    const url = urlInput.value.trim();
    if (!url) { say("请先填写订阅地址"); return; }
    setBusy(true);
    say("正在抓取订阅…");
    store.addWebcal(url, nameInput.value).then(function (r) {
      setBusy(false);
      if (!r.ok) { say("添加失败：" + r.error); return; }
      urlInput.value = "";
      nameInput.value = "";
      say("已添加「" + r.calendar.name + "」，共 " + r.calendar.events.length + " 条事件");
    });
  }

  function doImport(file) {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { say("文件太大（上限 8 MB）"); return; }
    const reader = new FileReader();
    reader.onload = function () {
      setBusy(true);
      store.importIcs(String(reader.result || ""), file.name).then(function (r) {
        setBusy(false);
        if (!r.ok) { say("导入失败：" + r.error); return; }
        say("已导入「" + r.calendar.name + "」，共 " + r.calendar.events.length + " 条事件");
      });
    };
    reader.onerror = function () { setBusy(false); say("读不出这个文件"); };
    reader.readAsText(file, "utf-8");
  }

  function doRefresh(id) {
    setBusy(true);
    store.refresh(id).then(function (r) {
      setBusy(false);
      if (!r.ok) { say("刷新失败：" + r.error); return; }
      say("已刷新，" + r.eventCount + " 条事件");
    });
  }

  form.addEventListener("click", function (event) {
    const node = event.target && event.target.closest ? event.target.closest("[data-action]") : null;
    if (node) {
      const action = node.dataset.action;
      if (action === "cal-close") { close(); return; }
      if (action === "cal-rename") { renamingId = node.dataset.id; pendingDeleteId = null; render(); return; }
      if (action === "cal-refresh") { doRefresh(node.dataset.id); return; }
      if (action === "cal-ask-delete") { pendingDeleteId = node.dataset.id; renamingId = null; render(); return; }
      if (action === "cal-cancel-delete") { pendingDeleteId = null; render(); return; }
      if (action === "cal-confirm-delete") {
        const name = (store.list().filter(function (c) { return c.id === node.dataset.id; })[0] || {}).name;
        store.remove(node.dataset.id);
        pendingDeleteId = null;
        say("已删除「" + (name || "日历") + "」");
        return;
      }
    }
    if (event.target === addBtn) doAdd();
  });

  urlInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); doAdd(); } });
  fileInput.addEventListener("change", function (e) {
    doImport(e.target.files && e.target.files[0]);
    e.target.value = "";
  });
  closeBtn.addEventListener("click", close);

  function close() {
    pendingDeleteId = null;
    renamingId = null;
    note.textContent = "";
    if (dialog.open && typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  }

  return {
    element: dialog,
    open: function () {
      render();
      if (typeof dialog.showModal === "function") { if (!dialog.open) dialog.showModal(); }
      else dialog.setAttribute("open", "");
    },
    refresh: render,
    close: close,
    isOpen: function () { return !!dialog.open; }
  };
}
