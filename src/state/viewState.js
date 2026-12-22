/**
 * 视图状态：焦点日、七天窗口锚点、用哪个筛选。主题直接跟随系统，不提供手动切换。
 * 焦点日和窗口是两回事：点日期只切焦点日，窗口不动；只有 << / >> 才平移窗口。
 * 焦点日跑出窗口（方向键/日期跳转）时窗口才跟过去，把焦点日放回第 2 行。
 * 与计划数据分开存 —— 清掉偏好不会影响计划。
 * 每次打开都从「今天」开始（这是每天都要用的工具），只记住筛选项。
 */
import { FILTER_IDS, LEGACY_VIEW_KEYS, OVERVIEW_DAYS_AFTER, OVERVIEW_DAYS_BEFORE, VIEW_KEY } from "../config.js";
import { createJsonStore } from "../data/storage.js";
import { addDays, diffDays, isValidDateKey, todayKey } from "../domain/datetime.js";

/** 主题直接跟随系统：系统深色用夜间调色板，否则日间。 */
export function resolveTheme(prefersDark) {
  return prefersDark ? "night" : "day";
}

export function createViewState(options) {
  const opts = options || {};
  const now = opts.now || function () { return new Date(); };
  const persistence = opts.persistence || createJsonStore({
    legacyKeys: LEGACY_VIEW_KEYS,
    key: VIEW_KEY,
    storage: opts.storage,
    version: 1
  });

  const listeners = new Set();
  const state = {
    date: todayKey(now()),
    window: todayKey(now()),
    filter: "all"
  };

  const stored = persistence.read();
  if (stored.data) {
    if (FILTER_IDS.indexOf(stored.data.filter) >= 0) state.filter = stored.data.filter;
  }

  function snapshot() {
    return { date: state.date, window: state.window, filter: state.filter };
  }

  function emit() {
    listeners.forEach(function (fn) { fn(snapshot()); });
  }

  function persist() {
    persistence.write({ filter: state.filter });
  }

  function setDate(dateKey) {
    if (!isValidDateKey(dateKey) || dateKey === state.date) return false;
    state.date = dateKey;
    // 焦点日在窗口内就只切焦点，窗口不动；跑出窗口才把窗口挪过去。
    const offset = diffDays(dateKey, state.window);
    if (offset < -OVERVIEW_DAYS_BEFORE || offset > OVERVIEW_DAYS_AFTER) {
      state.window = dateKey;
    }
    emit();
    return true;
  }

  /** << / >>：整个七天窗口平移，焦点日跟着走同样的天数。 */
  function stepWeek(delta) {
    state.window = addDays(state.window, delta);
    state.date = addDays(state.date, delta);
    emit();
    return true;
  }

  function goToday() {
    const today = todayKey(now());
    if (state.date === today && state.window === today) return false;
    state.date = today;
    state.window = today;
    emit();
    return true;
  }

  function setFilter(filter) {
    if (FILTER_IDS.indexOf(filter) < 0 || filter === state.filter) return false;
    state.filter = filter;
    persist();
    emit();
    return true;
  }


  return {
    get: snapshot,
    getDate: function () { return state.date; },
    getWindow: function () { return state.window; },
    getFilter: function () { return state.filter; },
    setDate: setDate,
    setFilter: setFilter,
    step: function (delta) { return setDate(addDays(state.date, delta)); },
    stepWeek: stepWeek,
    today: goToday,
    subscribe: function (fn) {
      listeners.add(fn);
      return function () { listeners.delete(fn); };
    }
  };
}
