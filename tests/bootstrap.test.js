// 启动时的数据来源判定：文件里已经清空了，就不能再拿浏览器里的影子/老键把计划救回来。
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideBootstrap } from "../src/data/serverStore.js";
import { DATA_KEY, VIEW_KEY } from "../src/config.js";

const PLANS = JSON.stringify({ version: 1, plans: [{ title: "通信原理", date: "2026-11-02" }] });
const VIEW = JSON.stringify({ theme: "dark" });

test("服务端有数据就用服务端的", function () {
  const d = decideBootstrap({
    serverKeys: { [DATA_KEY]: PLANS, [VIEW_KEY]: VIEW },
    serverSavedAt: "2026-11-01T12:00:00.000Z",
    shadow: { [DATA_KEY]: PLANS }
  });
  assert.equal(d.source, "server");
  assert.deepEqual(d.keys, {});
});

test("文件已存过但计划被清空：不再从影子复活", function () {
  const d = decideBootstrap({
    serverKeys: {},
    serverSavedAt: "2026-11-01T12:00:00.000Z",
    shadow: { [DATA_KEY]: PLANS },
    legacy: { [DATA_KEY]: PLANS }
  });
  assert.equal(d.source, "empty");
  assert.deepEqual(d.keys, {}, "清空就是清空，不该有数据被搬回来");
});

test("从没写过档（首次启动）才搬影子", function () {
  const d = decideBootstrap({
    serverKeys: {},
    serverSavedAt: null,
    shadow: { [DATA_KEY]: PLANS, [VIEW_KEY]: VIEW }
  });
  assert.equal(d.source, "shadow");
  assert.equal(d.keys[DATA_KEY], PLANS);
  assert.equal(d.keys[VIEW_KEY], VIEW);
});

test("影子比文件新（上次没存进盘）才允许盖过文件", function () {
  const d = decideBootstrap({
    serverKeys: {},
    serverSavedAt: "2026-11-01T12:00:00.000Z",
    shadow: { at: "2026-11-01T13:00:00.000Z", [DATA_KEY]: PLANS }
  });
  assert.equal(d.source, "shadow");

  const older = decideBootstrap({
    serverKeys: {},
    serverSavedAt: "2026-11-01T14:00:00.000Z",
    shadow: { at: "2026-11-01T13:00:00.000Z", [DATA_KEY]: PLANS }
  });
  assert.equal(older.source, "empty");

  const untimed = decideBootstrap({
    serverKeys: {},
    serverSavedAt: "2026-11-01T14:00:00.000Z",
    shadow: { [DATA_KEY]: PLANS }
  });
  assert.equal(untimed.source, "empty", "老格式的影子没有时间戳，按旧的处理");
});

test("首次启动才搬旧键，且迁移标记之后不再搬", function () {
  const first = decideBootstrap({ serverKeys: {}, legacy: { [DATA_KEY]: PLANS } });
  assert.equal(first.source, "legacy");

  const migrated = decideBootstrap({ serverKeys: {}, legacy: { [DATA_KEY]: PLANS }, migrated: true });
  assert.equal(migrated.source, "fresh");

  const archived = decideBootstrap({ serverKeys: {}, serverSavedAt: "2026-11-01T12:00:00.000Z", legacy: { [DATA_KEY]: PLANS } });
  assert.equal(archived.source, "empty");
});

test("坏时间戳不会让判定崩掉", function () {
  const d = decideBootstrap({
    serverKeys: {},
    serverSavedAt: "不是时间",
    shadow: { at: "也不是时间", [DATA_KEY]: PLANS }
  });
  assert.equal(d.source, "empty");
});
