// 日历仓储：多日历增删改、显示开关、刷新与失败保留、按天取事件（用假抓取代理喂真实 ICS）。
import test from "node:test";
import assert from "node:assert/strict";
import { createCalendarStore } from "../src/data/calendarStore.js";
import { createMemoryStorage } from "../src/data/storage.js";

const NOW = new Date(2026, 10, 1, 9, 0);
function now() { return new Date(NOW.getTime()); }

const CRLF = String.fromCharCode(13, 10);
const ICS_A = [
  "BEGIN:VCALENDAR", "X-WR-CALNAME:课程表", "X-APPLE-CALENDAR-COLOR:#83D754",
  "BEGIN:VEVENT", "UID:a1", "SUMMARY:通信原理", "DTSTART;TZID=Asia/Shanghai:20261102T080000",
  "DTEND;TZID=Asia/Shanghai:20261102T094000", "LOCATION:C302", "END:VEVENT",
  "BEGIN:VEVENT", "UID:a2", "SUMMARY:DSP原理", "DTSTART;TZID=Asia/Shanghai:20261102T163000",
  "DTEND;TZID=Asia/Shanghai:20261102T181000", "END:VEVENT",
  "END:VCALENDAR"
].join(CRLF);

const ICS_B = [
  "BEGIN:VCALENDAR", "X-WR-CALNAME:自主学习计划表",
  "BEGIN:VEVENT", "UID:b1", "SUMMARY:CET4·单词", "DTSTART:20261101T134000",
  "DTEND:20261101T144000", "RRULE:FREQ=DAILY;UNTIL=20261105T155959Z", "END:VEVENT",
  "END:VCALENDAR"
].join(CRLF);

const URL_A = "webcal://example.test/a";
const URL_B = "webcal://example.test/b";

/** 假服务：/api/calendar/fetch 按 url 返回预置 ICS，可切换成失败。 */
function fakeServer(feeds) {
  const docs = {};
  const state = { feeds: feeds, failWith: null, calls: 0 };
  const req = function (method, path, body) {
    if (path === "/api/calendar/fetch") {
      state.calls += 1;
      if (state.failWith) return Promise.resolve({ ok: false, error: state.failWith });
      const text = state.feeds[body && body.url];
      if (!text) return Promise.resolve({ ok: false, error: "远端返回 404 Not Found" });
      return Promise.resolve({ ok: true, json: { text: text, bytes: text.length, url: body.url } });
    }
    const name = path.replace("/api/doc/", "");
    if (method === "GET") return Promise.resolve({ ok: true, json: { doc: docs[name] || null } });
    docs[name] = body;
    return Promise.resolve({ ok: true, json: { path: name } });
  };
  req.docs = docs;
  req.state = state;
  return req;
}

function storeWith(req) {
  return createCalendarStore({ request: req, storage: createMemoryStorage(), now: now });
}

test("添加 webcal 订阅：解析名称、颜色并按天展开事件", async function () {
  const req = fakeServer({});
  req.state.feeds[URL_A] = ICS_A;
  const s = storeWith(req);
  await s.load();
  const r = await s.addWebcal(URL_A);
  assert.equal(r.ok, true, r.error);
  const list = s.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "课程表");
  assert.equal(list[0].color, "#83d754");
  assert.equal(list[0].type, "webcal");
  assert.equal(list[0].enabled, true);
  assert.equal(list[0].lastStatus, "ok");
  assert.equal(list[0].eventCount, 2);
});

test("地址非法 / 抓取失败 都给明确错误且不建日历", async function () {
  const req = fakeServer({});
  const s = storeWith(req);
  await s.load();
  assert.equal((await s.addWebcal("   ")).ok, false);
  assert.match((await s.addWebcal("ftp://x/y")).error, /webcal/);
  req.state.failWith = "网络不可达：timeout";
  const bad = await s.addWebcal(URL_A);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /网络不可达/);
  assert.equal(s.list().length, 0);
});

test("导入 ICS 文本，与订阅分开管理且可多个并存", async function () {
  const req = fakeServer({});
  req.state.feeds[URL_A] = ICS_A;
  const s = storeWith(req);
  await s.load();
  await s.addWebcal(URL_A);
  const r = await s.importIcs(ICS_B, "plan.ics");
  assert.equal(r.ok, true);
  assert.equal(r.calendar.type, "ics");
  assert.equal(r.calendar.fileName, "plan.ics");
  assert.equal(r.calendar.name, "自主学习计划表");
  assert.equal(s.list().length, 2);
});

test("损坏的 ICS 文件被拒绝，不影响已有日历", async function () {
  const req = fakeServer({});
  req.state.feeds[URL_A] = ICS_A;
  const s = storeWith(req);
  await s.load();
  await s.addWebcal(URL_A);
  const bad = await s.importIcs("这不是日历文件", "broken.ics");
  assert.equal(bad.ok, false);
  assert.match(bad.error, /iCalendar|没有解析到/);
  assert.equal(s.list().length, 1);
});

test("重复展开：UNTIL 内每天一条，越界不出现", async function () {
  const s = storeWith(fakeServer({}));
  await s.load();
  await s.importIcs(ICS_B, "plan.ics");
  assert.equal(s.occurrencesOn("2026-11-01").length, 1);
  assert.equal(s.occurrencesOn("2026-11-03").length, 1);
  assert.equal(s.occurrencesOn("2026-11-06").length, 0);
});

test("显示开关：关掉后当天取不到事件但数据仍在，开回来即恢复", async function () {
  const req = fakeServer({});
  req.state.feeds[URL_A] = ICS_A;
  const s = storeWith(req);
  await s.load();
  await s.addWebcal(URL_A);
  const id = s.list()[0].id;
  assert.equal(s.occurrencesOn("2026-11-02").length, 2);
  assert.equal(s.setEnabled(id, false), true);
  assert.equal(s.occurrencesOn("2026-11-02").length, 0);
  assert.equal(s.list()[0].eventCount, 2);
  s.setEnabled(id, true);
  assert.equal(s.occurrencesOn("2026-11-02").length, 2);
});

test("隐藏一个日历不影响另一个", async function () {
  const req = fakeServer({});
  req.state.feeds[URL_A] = ICS_A;
  req.state.feeds[URL_B] = ICS_B;
  const s = storeWith(req);
  await s.load();
  await s.addWebcal(URL_A);
  await s.addWebcal(URL_B);
  const both = s.list();
  const a = both[0].id;
  const b = both[1].id;
  s.setEnabled(a, false);
  const on = s.occurrencesOn("2026-11-02");
  assert.ok(on.every(function (o) { return o.calendarId !== a; }));
  assert.ok(on.some(function (o) { return o.calendarId === b; }));
});

test("刷新成功更新事件；刷新失败保留旧事件并标记错误", async function () {
  const req = fakeServer({});
  req.state.feeds[URL_A] = ICS_A;
  const s = storeWith(req);
  await s.load();
  await s.addWebcal(URL_A);
  const id = s.list()[0].id;
  req.state.feeds[URL_A] = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:z", "SUMMARY:新代课",
    "DTSTART:20261102T080000", "END:VEVENT", "END:VCALENDAR"].join(CRLF);
  const ok = await s.refresh(id);
  assert.equal(ok.ok, true);
  assert.equal(s.list()[0].eventCount, 1);
  req.state.failWith = "抓取超时（20 秒）";
  const failed = await s.refresh(id);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /超时/);
  const after = s.list()[0];
  assert.equal(after.lastStatus, "error");
  assert.match(after.lastError, /超时/);
  assert.equal(after.eventCount, 1);
});

test("改名与删除", async function () {
  const req = fakeServer({});
  req.state.feeds[URL_A] = ICS_A;
  const s = storeWith(req);
  await s.load();
  await s.addWebcal(URL_A);
  const id = s.list()[0].id;
  assert.equal(s.rename(id, "  我的课表  "), true);
  assert.equal(s.list()[0].name, "我的课表");
  assert.equal(s.rename(id, "   "), false);
  assert.equal(s.remove(id), true);
  assert.equal(s.list().length, 0);
  assert.equal(s.remove("nope"), false);
});

test("重启后日历、事件与显示状态都恢复", async function () {
  const req = fakeServer({});
  req.state.feeds[URL_A] = ICS_A;
  req.state.feeds[URL_B] = ICS_B;
  const a = storeWith(req);
  await a.load();
  await a.addWebcal(URL_A);
  await a.addWebcal(URL_B);
  const first = a.list()[0].id;
  a.setEnabled(first, false);
  a.flush();

  const b = storeWith(req);
  await b.load();
  assert.equal(b.list().length, 2);
  assert.equal(b.list()[0].enabled, false);
  assert.equal(b.list()[0].eventCount, 2);
  assert.equal(b.list()[1].enabled, true);
  assert.equal(b.occurrencesOn("2026-11-02").length, 1);
});

test("occurrencesOn 产出与计划同形状并带日历来源标记", async function () {
  const req = fakeServer({});
  req.state.feeds[URL_A] = ICS_A;
  const s = storeWith(req);
  await s.load();
  await s.addWebcal(URL_A);
  const list = s.occurrencesOn("2026-11-02");
  const dsp = list.filter(function (o) { return /DSP/.test(o.title); })[0];
  assert.ok(dsp, "应取到 DSP 事件");
  assert.equal(dsp.start, "16:30");
  assert.equal(dsp.end, "18:10");
  assert.equal(dsp.kind, "calendar-event");
  assert.equal(dsp.repeat, "none");
  assert.equal(dsp.status, "todo");
  assert.ok(dsp.calendarId);
  assert.equal(dsp.calendarName, "课程表");
});

test("refreshAll 只刷订阅、可只刷过期项", async function () {
  const req = fakeServer({});
  req.state.feeds[URL_A] = ICS_A;
  const s = storeWith(req);
  await s.load();
  await s.addWebcal(URL_A);
  await s.importIcs(ICS_B, "plan.ics");
  req.state.calls = 0;
  const all = await s.refreshAll(false);
  assert.equal(all.attempted, 1);
  assert.equal(all.ok, 1);
  const stale = await s.refreshAll(true);
  assert.equal(stale.attempted, 0);
});

test("没有本机服务时订阅给出可理解提示，但本地导入仍可用", async function () {
  const s = createCalendarStore({ request: null, storage: createMemoryStorage(), now: now });
  await s.load();
  const r = await s.addWebcal(URL_A);
  assert.equal(r.ok, false);
  assert.match(r.error, /Planora\.exe|本机服务/);
  assert.equal((await s.importIcs(ICS_A, "a.ics")).ok, true);
});
