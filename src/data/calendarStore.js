/**
 * 日历仓储：多日历（webcal 订阅 + 本地 ICS 导入）的注册表与事件缓存。
 *
 * 数据落在程序目录 data\Calendars.json，和 planora.json（计划）、StickyNote.json（便利贴）
 * 完全分开 —— 外部订阅事件绝不写进原生任务，删日历也不会碰到用户自己的计划。
 *
 * 事件在同步时按日期展开成「一天一行」缓存下来（与既有 Calendars.json 的形状一致），
 * 日程表每天只做一次过滤，不必在渲染时跑重复规则。
 */
import { CALENDARS_DOC, CALENDAR_FETCH_API, CALENDAR_PALETTE, CALENDAR_STALE_MS, NOTE_MAX_CHARS } from "../config.js";
import { createDocStore } from "./docStore.js";
import { parseCalendar, materializeEvents, expansionWindow } from "../domain/ics.js";

const MAX_EVENTS_PER_CAL = 20000;
const TITLE_MAX = 60;

let seq = 0;
function makeId(kind, now) {
  seq += 1;
  return "cal-" + kind + "-" + ((now || Date.now()) + "").toString(36) + "-" + seq.toString(36);
}

function trimTitle(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);
}

/** 认一份日历记录；坏条目直接丢，保证 UI 拿到的永远是干净结构。 */
function normalizeCalendar(raw, index) {
  if (!raw || typeof raw !== "object") return null;
  const type = raw.type === "ics" ? "ics" : raw.type === "webcal" ? "webcal" : null;
  if (!type) return null;
  const id = typeof raw.id === "string" && raw.id ? raw.id : makeId(type.slice(0, 3), Date.now());
  const events = Array.isArray(raw.events) ? raw.events.filter(function (e) {
    return e && typeof e === "object" && typeof e.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.date);
  }).slice(0, MAX_EVENTS_PER_CAL).map(function (e, i) {
    return {
      id: typeof e.id === "string" && e.id ? e.id : "evt-" + i,
      uid: typeof e.uid === "string" ? e.uid : "",
      title: trimTitle(e.title || e.summary) || "（无标题）",
      summary: trimTitle(e.summary || e.title),
      date: e.date,
      start: /^\d{2}:\d{2}$/.test(e.start || "") ? e.start : "00:00",
      end: /^\d{2}:\d{2}$/.test(e.end || "") ? e.end : "23:59",
      allDay: !!e.allDay || !!e.isAllDay,
      isAllDay: !!e.isAllDay || !!e.allDay,
      location: typeof e.location === "string" ? e.location.slice(0, 120) : "",
      description: typeof e.description === "string" ? e.description.slice(0, NOTE_MAX_CHARS) : ""
    };
  }) : [];
  return {
    id: id,
    name: trimTitle(raw.name) || (type === "webcal" ? "订阅日历" : "导入的日历"),
    type: type,
    url: typeof raw.url === "string" ? raw.url : null,
    fileName: typeof raw.fileName === "string" ? raw.fileName : null,
    color: typeof raw.color === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.color) ? raw.color.toLowerCase() : CALENDAR_PALETTE[index % CALENDAR_PALETTE.length],
    enabled: raw.enabled !== false,
    lastUpdated: typeof raw.lastUpdated === "string" ? raw.lastUpdated : null,
    lastStatus: raw.lastStatus === "error" ? "error" : raw.lastStatus === "ok" ? "ok" : null,
    lastError: typeof raw.lastError === "string" ? raw.lastError : null,
    events: events
  };
}

/** 日历颜色：优先用订阅源自带的（iCloud 会给每个日历配色），没有就从调色板轮着分配。 */
function feedColor(parsed, index) {
  const c = parsed && parsed.color;
  if (typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c.trim())) return c.trim().toLowerCase();
  return CALENDAR_PALETTE[index % CALENDAR_PALETTE.length];
}

export function createCalendarStore(options) {
  const opts = options || {};
  const request = opts.request || null;
  const now = opts.now || function () { return new Date(); };
  const doc = createDocStore({ name: CALENDARS_DOC, request: request, storage: opts.storage, fallbackKey: "planora/doc/calendars" });

  const listeners = new Set();
  let calendars = [];
  let refreshing = {};      // id -> true，防同一日历并发抓取

  function emit() {
    const snapshot = api.list();
    listeners.forEach(function (fn) { fn(snapshot); });
  }

  function persist() {
    doc.set({ format: "planora-calendars/v1", version: 1, savedAt: now().toISOString(), calendars: calendars });
  }

  function find(id) {
    for (let i = 0; i < calendars.length; i += 1) if (calendars[i].id === id) return calendars[i];
    return null;
  }

  /** 抓一份订阅并落成事件；失败时保留原数据，只更新状态与错误。 */
  function fetchAndBuild(url) {
    if (typeof request !== "function") {
      return Promise.resolve({ ok: false, error: "当前是 file:// 直开，没有本机服务代抓，请用 Planora.exe 启动后再订阅。" });
    }
    return request("POST", CALENDAR_FETCH_API, { url: url }).then(function (res) {
      if (!res || !res.ok) return { ok: false, error: (res && res.error) || "抓取失败" };
      const text = res.json && res.json.text;
      if (!text) return { ok: false, error: "订阅源返回空内容" };
      const parsed = parseCalendar(text);
      if (!parsed.events.length) {
        return { ok: false, error: parsed.warnings[0] || "没有解析到任何事件（不是有效的 ICS 日历？）" };
      }
      const win = expansionWindow(now(), parsed.events);
      return { ok: true, parsed: parsed, rows: materializeEvents(parsed.events, win) };
    });
  }

  /** 从解析结果更新事件与同步状态。名称/颜色只在「还没有像样的值」时才采用源里的。 */
  function applyParsed(cal, parsed, rows) {
    cal.events = rows;
    if (isPlaceholderName(cal.name)) cal.name = trimTitle(parsed.name) || cal.name;
    cal.lastUpdated = now().toISOString();
    cal.lastStatus = "ok";
    cal.lastError = null;
  }

  const PLACEHOLDER_NAMES = { "订阅日历": true, "导入的日历": true };
  function isPlaceholderName(name) { return !name || PLACEHOLDER_NAMES[name] === true; }

  const api = {
    /** 启动：读文档并归一化。 */
    load: function () {
      return doc.load().then(function () {
        const d = doc.get();
        const list = d && Array.isArray(d.calendars) ? d.calendars : [];
        calendars = list.map(normalizeCalendar).filter(Boolean);
        return api.list();
      });
    },
    list: function () {
      return calendars.map(function (c) {
        return {
          id: c.id, name: c.name, type: c.type, url: c.url, fileName: c.fileName,
          color: c.color, enabled: c.enabled, lastUpdated: c.lastUpdated,
          lastStatus: c.lastStatus, lastError: c.lastError, eventCount: c.events.length
        };
      });
    },
    hasCalendars: function () { return calendars.length > 0; },
    /** 添加 webcal 订阅。成功返回 {ok:true, calendar}，失败返回 {ok:false, error}。 */
    addWebcal: function (url, name) {
      const target = String(url || "").trim();
      if (!target) return Promise.resolve({ ok: false, error: "请先填写订阅地址" });
      if (!/^(webcal|https?):\/\//i.test(target)) {
        return Promise.resolve({ ok: false, error: "地址要以 webcal:// 或 http(s):// 开头" });
      }
      return fetchAndBuild(target).then(function (r) {
        if (!r.ok) return { ok: false, error: r.error };
        const cal = normalizeCalendar({
          id: makeId("webcal", now().getTime()), type: "webcal", url: target,
          name: trimTitle(name) || null, color: feedColor(r.parsed, calendars.length),
          enabled: true
        }, calendars.length);
        applyParsed(cal, r.parsed, r.rows);
        calendars = calendars.concat([cal]);
        persist();
        emit();
        return { ok: true, calendar: cal };
      });
    },
    /** 导入本地 ICS 文本（文件由 UI 读好再传进来）。 */
    importIcs: function (text, fileName, name) {
      const parsed = parseCalendar(text);
      if (!parsed.events.length) {
        return Promise.resolve({ ok: false, error: parsed.warnings[0] || "没有解析到任何事件（文件可能已损坏）" });
      }
      const win = expansionWindow(now(), parsed.events);
      const cal = normalizeCalendar({
        id: makeId("ics", now().getTime()), type: "ics", fileName: fileName || null,
        name: trimTitle(name) || trimTitle(parsed.name) || (fileName || "导入的日历"),
        color: feedColor(parsed, calendars.length), enabled: true
      }, calendars.length);
      applyParsed(cal, parsed, materializeEvents(parsed.events, win));
      calendars = calendars.concat([cal]);
      persist();
      emit();
      return Promise.resolve({ ok: true, calendar: cal });
    },
    rename: function (id, name) {
      const cal = find(id);
      const clean = trimTitle(name);
      if (!cal || !clean) return false;
      cal.name = clean;
      persist();
      emit();
      return true;
    },
    /** 显示开关：只改 enabled，事件数据一律保留。 */
    setEnabled: function (id, enabled) {
      const cal = find(id);
      if (!cal) return false;
      cal.enabled = !!enabled;
      persist();
      emit();
      return true;
    },
    toggle: function (id) {
      const cal = find(id);
      if (!cal) return false;
      return api.setEnabled(id, !cal.enabled);
    },
    remove: function (id) {
      const before = calendars.length;
      calendars = calendars.filter(function (c) { return c.id !== id; });
      if (calendars.length === before) return false;
      persist();
      emit();
      return true;
    },
    /** 手动刷新一个订阅日历；失败保留旧事件，只标错误。 */
    refresh: function (id) {
      const cal = find(id);
      if (!cal) return Promise.resolve({ ok: false, error: "没有这个日历" });
      if (cal.type !== "webcal") return Promise.resolve({ ok: false, error: "导入的日历不需要刷新" });
      if (!cal.url) return Promise.resolve({ ok: false, error: "这个日历没有订阅地址" });
      if (refreshing[cal.id]) return Promise.resolve({ ok: false, error: "这个日历正在刷新" });
      refreshing[cal.id] = true;
      return fetchAndBuild(cal.url).then(function (r) {
        delete refreshing[cal.id];
        if (!r.ok) {
          cal.lastStatus = "error";
          cal.lastError = r.error;
          cal.lastUpdated = now().toISOString();
          persist();
          emit();
          return { ok: false, error: r.error };
        }
        applyParsed(cal, r.parsed, r.rows);
        persist();
        emit();
        return { ok: true, eventCount: cal.events.length };
      });
    },
    /** 刷新所有（或只刷过期的）订阅日历。 */
    refreshAll: function (onlyStale) {
      const due = calendars.filter(function (c) {
        if (c.type !== "webcal" || !c.url) return false;
        if (!onlyStale) return true;
        if (!c.lastUpdated) return true;
        const t = new Date(c.lastUpdated).getTime();
        return !Number.isFinite(t) || (now().getTime() - t) > CALENDAR_STALE_MS;
      });
      if (!due.length) return Promise.resolve({ attempted: 0, ok: 0, failed: 0 });
      let ok = 0;
      let failed = 0;
      return due.reduce(function (chain, c) {
        return chain.then(function () {
          return api.refresh(c.id).then(function (r) { if (r.ok) ok += 1; else failed += 1; });
        });
      }, Promise.resolve()).then(function () {
        return { attempted: due.length, ok: ok, failed: failed };
      });
    },
    /** 某天要显示的事件（只取开启显示的日历），产出与计划同形状的对象。 */
    occurrencesOn: function (dateKey) {
      const out = [];
      calendars.forEach(function (c) {
        if (!c.enabled) return;
        c.events.forEach(function (e) {
          if (e.date !== dateKey) return;
          out.push({
            id: "cal:" + c.id + ":" + e.uid + ":" + e.date + ":" + e.start,
            title: e.title,
            date: dateKey,
            start: e.start,
            end: e.end,
            priority: "medium",
            status: "todo",
            repeat: "none",
            repeatUntil: null,
            overrides: {},
            allDay: e.allDay,
            location: e.location,
            description: e.description,
            kind: "calendar-event",
            calendarId: c.id,
            calendarName: c.name,
            calendarColor: c.color
          });
        });
      });
      return out;
    },
    subscribe: function (fn) {
      listeners.add(fn);
      return function () { listeners.delete(fn); };
    },
    flush: function () { doc.flushNow(); }
  };
  return api;
}
