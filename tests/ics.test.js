// ICS 解析：真实课程表/计划表的形态 + 合成用例覆盖全天、UTC、各种 RRULE、例外与坏数据。
import test from "node:test";
import assert from "node:assert/strict";
import { parseCalendar, parseDateTime, parseRRule, eventOccursOn, toPlanLike } from "../src/domain/ics.js";

function wrap(body, extra) {
  return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" + (extra || "") + body + "END:VCALENDAR\r\n";
}
function ev(body) { return wrap("BEGIN:VEVENT\r\n" + body + "END:VEVENT\r\n"); }
function find(cal, title) { return cal.events.filter(function (e) { return e.title === title; })[0]; }
function occurs(cal, title, date) { const e = find(cal, title); return !!e && eventOccursOn(e, date); }

test("解析名称、颜色与事件字段", function () {
  const cal = parseCalendar(wrap(
    "BEGIN:VEVENT\r\nUID:u1\r\nSUMMARY:DSP原理\r\nDTSTART;TZID=Asia/Shanghai:20261102T163000\r\n" +
    "DTEND;TZID=Asia/Shanghai:20261102T181000\r\nLOCATION:C216\r\nDESCRIPTION:教师：王芳莲\r\nEND:VEVENT\r\n",
    "X-WR-CALNAME:课程表\r\nX-APPLE-CALENDAR-COLOR:#83D754\r\n"));
  assert.equal(cal.name, "课程表");
  assert.equal(cal.color, "#83d754");
  assert.equal(cal.events.length, 1);
  const e = cal.events[0];
  assert.equal(e.title, "DSP原理");
  assert.equal(e.startTime, "16:30");
  assert.equal(e.endTime, "18:10");
  assert.equal(e.location, "C216");
  assert.equal(e.allDay, false);
});

test("VTIMEZONE 里的 DTSTART/RRULE 不会被当成事件", function () {
  const cal = parseCalendar(wrap(
    "BEGIN:VTIMEZONE\r\nTZID:Asia/Shanghai\r\nBEGIN:STANDARD\r\nDTSTART:19860914T020000\r\n" +
    "RRULE:FREQ=YEARLY;UNTIL=19910914T170000Z\r\nTZOFFSETTO:+0800\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n" +
    "BEGIN:VEVENT\r\nUID:ok\r\nSUMMARY:真事件\r\nDTSTART:20261102T163000\r\nEND:VEVENT\r\n"));
  assert.equal(cal.events.length, 1);
  assert.equal(cal.events[0].title, "真事件");
});

test("折行还原 + 文本转义", function () {
  // 用字符码构造反斜杠与 CRLF，免得测试文件里的 \\n 被写成真的换行
  const BS = String.fromCharCode(92);
  const CRLF = String.fromCharCode(13, 10);
  const raw = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:fold",
    "SUMMARY:很长的标题前半" + CRLF + " 后半段",
    "DESCRIPTION:第一行" + BS + "n第二行" + BS + ",逗号",
    "DTSTART:20261102T080000", "END:VEVENT", "END:VCALENDAR"].join(CRLF);
  const cal = parseCalendar(raw);
  assert.equal(cal.events[0].title, "很长的标题前半后半段");
  assert.equal(cal.events[0].description, "第一行" + String.fromCharCode(10) + "第二行,逗号");
});

test("全天事件（VALUE=DATE）", function () {
  const cal = parseCalendar(ev("UID:ad\r\nSUMMARY:运动会\r\nDTSTART;VALUE=DATE:20261105\r\nDTEND;VALUE=DATE:20261106\r\n"));
  const e = cal.events[0];
  assert.equal(e.allDay, true);
  assert.equal(eventOccursOn(e, "2026-11-05"), true);
  assert.equal(eventOccursOn(e, "2026-11-04"), false);
});

test("UTC 时间折算到本地墙上时间", function () {
  const dt = parseDateTime("20261102T163000Z");
  assert.equal(dt.allDay, false);
  // 只要求它按本机时区换算，不假设具体偏移
  assert.match(dt.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(dt.time, /^\d{2}:\d{2}$/);
});

test("无 DTEND 的定时事件默认一小时", function () {
  const cal = parseCalendar(ev("UID:noend\r\nSUMMARY:课\r\nDTSTART:20261102T230000\r\n"));
  assert.equal(cal.events[0].endTime, "23:59");   // 不越过午夜
});

test("RRULE DAILY + UNTIL 在边界日内出现、次日消失", function () {
  const cal = parseCalendar(ev("UID:d\r\nSUMMARY:每日\r\nDTSTART:20260925T134000\r\nRRULE:FREQ=DAILY;UNTIL=20261212T155959Z\r\n"));
  assert.equal(occurs(cal, "每日", "2026-09-24"), false);
  assert.equal(occurs(cal, "每日", "2026-09-25"), true);
  assert.equal(occurs(cal, "每日", "2026-12-12"), true);
  assert.equal(occurs(cal, "每日", "2026-12-13"), false);
});

test("RRULE DAILY;INTERVAL=2 隔天出现", function () {
  const cal = parseCalendar(ev("UID:i2\r\nSUMMARY:隔天\r\nDTSTART:20261101T100000\r\nRRULE:FREQ=DAILY;INTERVAL=2\r\n"));
  assert.equal(occurs(cal, "隔天", "2026-11-01"), true);
  assert.equal(occurs(cal, "隔天", "2026-11-02"), false);
  assert.equal(occurs(cal, "隔天", "2026-11-03"), true);
});

test("RRULE WEEKLY;BYDAY 只命中指定星期", function () {
  // 2026-11-02 是周一
  const cal = parseCalendar(ev("UID:w\r\nSUMMARY:周一周三\r\nDTSTART:20261102T100000\r\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE\r\n"));
  assert.equal(occurs(cal, "周一周三", "2026-11-02"), true);   // 周一
  assert.equal(occurs(cal, "周一周三", "2026-11-03"), false);  // 周二
  assert.equal(occurs(cal, "周一周三", "2026-11-04"), true);   // 周三
  assert.equal(occurs(cal, "周一周三", "2026-11-09"), true);   // 下周一
});

test("RRULE MONTHLY;BYMONTHDAY 命中同一天", function () {
  const cal = parseCalendar(ev("UID:m\r\nSUMMARY:每月15\r\nDTSTART:20261115T100000\r\nRRULE:FREQ=MONTHLY;BYMONTHDAY=15\r\n"));
  assert.equal(occurs(cal, "每月15", "2026-12-15"), true);
  assert.equal(occurs(cal, "每月15", "2026-12-16"), false);
});

test("RRULE YEARLY 每年同一天", function () {
  const cal = parseCalendar(ev("UID:y\r\nSUMMARY:生日\r\nDTSTART:20260511T100000\r\nRRULE:FREQ=YEARLY\r\n"));
  assert.equal(occurs(cal, "生日", "2027-05-11"), true);
  assert.equal(occurs(cal, "生日", "2027-05-12"), false);
});

test("RRULE COUNT=3 只出现三次", function () {
  const cal = parseCalendar(ev("UID:c3\r\nSUMMARY:三次\r\nDTSTART:20261102T100000\r\nRRULE:FREQ=DAILY;COUNT=3\r\n"));
  assert.equal(occurs(cal, "三次", "2026-11-02"), true);
  assert.equal(occurs(cal, "三次", "2026-11-03"), true);
  assert.equal(occurs(cal, "三次", "2026-11-04"), true);
  assert.equal(occurs(cal, "三次", "2026-11-05"), false);
});

test("EXDATE 排除某天，RDATE 补上某天", function () {
  const cal = parseCalendar(ev("UID:x\r\nSUMMARY:课\r\nDTSTART:20261102T100000\r\nRRULE:FREQ=DAILY;UNTIL=20261110T000000Z\r\nEXDATE:20261104\r\nRDATE:20261111\r\n"));
  assert.equal(occurs(cal, "课", "2026-11-03"), true);
  assert.equal(occurs(cal, "课", "2026-11-04"), false);  // 被排除
  assert.equal(occurs(cal, "课", "2026-11-11"), true);   // 被补上
});

test("UID 重复会被合并，保留后出现的", function () {
  const cal = parseCalendar(wrap(
    "BEGIN:VEVENT\r\nUID:same\r\nSUMMARY:旧\r\nDTSTART:20261102T100000\r\nEND:VEVENT\r\n" +
    "BEGIN:VEVENT\r\nUID:same\r\nSUMMARY:新\r\nDTSTART:20261102T110000\r\nEND:VEVENT\r\n"));
  assert.equal(cal.events.length, 1);
  assert.equal(cal.events[0].title, "新");
});

test("坏数据：非 ICS 文本 / 缺字段事件 都不抛错，只给警告", function () {
  const notIcs = parseCalendar("你好，这不是日历");
  assert.equal(notIcs.events.length, 0);
  assert.match(notIcs.warnings[0], /iCalendar/);

  const partial = parseCalendar(wrap(
    "BEGIN:VEVENT\r\nUID:noTitle\r\nDTSTART:20261102T100000\r\nEND:VEVENT\r\n" +
    "BEGIN:VEVENT\r\nUID:noStart\r\nSUMMARY:没开始时间\r\nEND:VEVENT\r\n" +
    "BEGIN:VEVENT\r\nUID:good\r\nSUMMARY:好的\r\nDTSTART:20261102T100000\r\nEND:VEVENT\r\n"));
  assert.equal(partial.events.length, 1);
  assert.equal(partial.events[0].title, "好的");
  assert.ok(partial.warnings.length >= 2);
});

test("parseRRule 解析各字段", function () {
  const r = parseRRule("FREQ=WEEKLY;INTERVAL=2;COUNT=10;UNTIL=20261212T155959Z;BYDAY=MO,WE;BYMONTHDAY=1,-1");
  assert.equal(r.freq, "WEEKLY");
  assert.equal(r.interval, 2);
  assert.equal(r.count, 10);
  assert.equal(r.until, "2026-12-12");
  assert.deepEqual(r.byday, ["MO", "WE"]);
  assert.deepEqual(r.bymonthday, [1, -1]);
});

test("toPlanLike 产出与计划同形状，并带上日历来源标记", function () {
  const cal = parseCalendar(ev("UID:t1\r\nSUMMARY:课\r\nDTSTART:20261102T163000\r\nDTEND:20261102T181000\r\n"));
  const p = toPlanLike(cal.events[0], "2026-11-02", { id: "cal-a", name: "课程表", color: "#83d754" });
  assert.equal(p.start, "16:30");
  assert.equal(p.end, "18:10");
  assert.equal(p.repeat, "none");
  assert.equal(p.kind, "calendar-event");
  assert.equal(p.calendarId, "cal-a");
  assert.equal(p.calendarName, "课程表");
  assert.match(p.id, /^cal:cal-a:t1:2026-11-02$/);
});
