/**
 * 视图状态：当前看哪一天、用哪个筛选。主题直接跟随系统，不提供手动切换。
 * 与计划数据分开存 —— 清掉偏好不会影响计划。
 * 每次打开都从「今天」开始（这是每天都要用的工具），只记住筛选项。
 */
import { FILTER_IDS, LEGACY_VIEW_KEYS, VIEW_KEY } from "../config.js";
import { createJsonStore } from "../data/storage.js";
import { addDays, isValidDateKey, todayKey } from "../domain/datetime.js";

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
    filter: "all"
  };

  const stored = persistence.read();
  if (stored.data) {
    if (FILTER_IDS.indexOf(stored.data.filter) >= 0) state.filter = stored.data.filter;
  }

  function snapshot() {
    return { date: state.date, filter: state.filter };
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
    getFilter: function () { return state.filter; },
    setDate: setDate,
    setFilter: setFilter,
    step: function (delta) { return setDate(addDays(state.date, delta)); },
    today: function () { return setDate(todayKey(now())); },
    subscribe: function (fn) {
      listeners.add(fn);
      return function () { listeners.delete(fn); };
    }
  };
}
