import test from "node:test";
import assert from "node:assert/strict";
import { createViewState, resolveTheme } from "../src/state/viewState.js";
import { createMemoryStorage } from "../src/data/storage.js";

const FIXED = new Date(2026, 9, 8, 9, 0);
const VIEW_KEY = "planora/view/v1";

function make(storage) {
  return createViewState({ storage: storage, now: function () { return FIXED; } });
}

test("默认从今天开始，筛选用全部", function () {
  const view = make(createMemoryStorage()).get();
  assert.deepEqual(view, { date: "2026-10-08", window: "2026-10-08", filter: "all" });
});

test("筛选会记住，日期每次都回到今天", function () {
  const storage = createMemoryStorage();
  const view = make(storage);
  view.setFilter("done");
  view.setDate("2026-10-20");

  const reopened = make(storage);
  assert.equal(reopened.getFilter(), "done");
  assert.equal(reopened.getDate(), "2026-10-08", "每天打开都应该落在今天");
});

test("非法值被拒绝且不触发变更", function () {
  const view = make(createMemoryStorage());
  let notified = 0;
  view.subscribe(function () { notified += 1; });
  assert.equal(view.setFilter("bogus"), false);
  assert.equal(view.setDate("2026-02-30"), false);
  assert.equal(view.setDate("2026-10-08"), false, "同一天不算变更");
  assert.equal(notified, 0);
});

test("step 前后翻页与回到今天", function () {
  const view = make(createMemoryStorage());
  view.step(-1);
  assert.equal(view.getDate(), "2026-10-07");
  view.step(1);
  assert.equal(view.getDate(), "2026-10-08");
  view.step(5);
  assert.equal(view.getDate(), "2026-10-13");
  view.today();
  assert.equal(view.getDate(), "2026-10-08");
});

test("存档里的脏偏好会被忽略", function () {
  const storage = createMemoryStorage({ [VIEW_KEY]: JSON.stringify({ version: 1, filter: "nope", theme: "neon" }) });
  const view = make(storage);
  assert.equal(view.getFilter(), "all");
});

test("resolveTheme 直接跟随系统深浅", function () {
  assert.equal(resolveTheme(true), "night");
  assert.equal(resolveTheme(false), "day");
});

test("点窗口内的日期只切焦点日，窗口不动；<< >> 才平移窗口", function () {
  const view = make(createMemoryStorage()); // 今天 2026-10-08，窗口 10-07..10-13
  view.setDate("2026-10-12");
  assert.equal(view.getDate(), "2026-10-12");
  assert.equal(view.getWindow(), "2026-10-08", "窗口内点日期不许移窗");
  view.step(1); // 10-13 还在窗口内
  assert.equal(view.getWindow(), "2026-10-08");
  view.step(1); // 10-14 跑出窗口，窗口跟过去
  assert.equal(view.getDate(), "2026-10-14");
  assert.equal(view.getWindow(), "2026-10-14");
  view.stepWeek(7); // >> 整窗平移，焦点跟着走
  assert.equal(view.getWindow(), "2026-10-21");
  assert.equal(view.getDate(), "2026-10-21");
  view.stepWeek(-7);
  assert.equal(view.getWindow(), "2026-10-14");
  view.today(); // 回到今天，焦点与窗口一起复位
  assert.equal(view.getDate(), "2026-10-08");
  assert.equal(view.getWindow(), "2026-10-08");
});
