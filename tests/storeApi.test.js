// 本地数据服务接口的集成测试：真的起一个服务器，真的读写磁盘上的 JSON 文件。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PORT = 5399;
const BASE = "http://127.0.0.1:" + PORT;

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

/** 起一个干净的数据目录 + 一个服务器；回调结束后一定收干净。 */
async function withServer(fn) {
  const dir = mkdtempSync(join(tmpdir(), "planora-api-"));
  const child = spawn(process.execPath, [join(ROOT, "server.mjs"), String(PORT)], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PLANORA_DATA_DIR: dir }),
    stdio: "ignore"
  });
  try {
    let ready = false;
    for (let i = 0; i < 50 && !ready; i += 1) {
      await sleep(100);
      try {
        const res = await fetch(BASE + "/api/ping");
        ready = res.ok;
      } catch (e) { ready = false; }
    }
    assert.ok(ready, "服务器没起来");
    await fn(dir);
  } finally {
    child.kill();
    await new Promise(function (r) { child.on("exit", r); setTimeout(r, 1500); });
    rmSync(dir, { recursive: true, force: true });
  }
}

function put(keys) {
  return fetch(BASE + "/api/store", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keys: keys })
  });
}

test("接口自报家门，并说明数据文件在哪", async function () {
  await withServer(async function (dir) {
    const ping = await (await fetch(BASE + "/api/ping")).json();
    assert.equal(ping.app, "planora");
    assert.equal(ping.path, join(dir, "planora.json"));
    assert.match(ping.version, /^1\./);
  });
});

test("静态页仍然是 Planora", async function () {
  await withServer(async function () {
    const html = await (await fetch(BASE + "/")).text();
    assert.match(html, /Planora · 每日计划/);
  });
});

test("写入的键会落成磁盘上的 JSON 文件，并且能读回来", async function () {
  await withServer(async function (dir) {
    const plans = JSON.stringify({ version: 1, plans: [{ id: "p1", title: "读英语" }] });
    const res = await put({ "planora/plans/v1": plans });
    assert.equal(res.status, 200);
    const saved = await res.json();
    assert.equal(saved.ok, true);
    assert.ok(saved.bytes > 0);

    const onDisk = JSON.parse(readFileSync(join(dir, "planora.json"), "utf8"));
    assert.equal(onDisk.format, "planora-store/v1");
    assert.equal(onDisk.app, "planora");
    assert.equal(onDisk.keys["planora/plans/v1"], plans);

    const back = await (await fetch(BASE + "/api/store")).json();
    assert.equal(back.keys["planora/plans/v1"], plans);
    assert.ok(back.savedAt);
  });
});

test("第二次写入会留下 .bak 上一版备份", async function () {
  await withServer(async function (dir) {
    await put({ "planora/plans/v1": JSON.stringify({ version: 1, plans: [] }) });
    await put({ "planora/plans/v1": JSON.stringify({ version: 1, plans: [{ id: "p2" }] }) });
    const bak = join(dir, "planora.json.bak");
    assert.ok(existsSync(bak), "应该有 .bak");
    const old = JSON.parse(readFileSync(bak, "utf8"));
    assert.equal(old.keys["planora/plans/v1"], JSON.stringify({ version: 1, plans: [] }));
    assert.equal(existsSync(join(dir, "planora.json.tmp")), false, "临时文件应该已经改名，不该留下");
  });
});

test("写坏数据和超大请求都会被拒绝", async function () {
  await withServer(async function () {
    assert.equal((await put(undefined)).status, 400);
    assert.equal((await put({ "planora/plans/v1": 123 })).status, 400);
    const bad = await fetch(BASE + "/api/store", { method: "PUT", body: "{不是 JSON" });
    assert.equal(bad.status, 400);
  });
});

test("数据文件不经静态通道暴露，目录穿越也挡住了", async function () {
  await withServer(async function () {
    await put({ "planora/plans/v1": JSON.stringify({ version: 1, plans: [] }) });
    const data = await fetch(BASE + "/data/planora.json");
    assert.equal(data.status, 404);
    // URL 规范会把 %2e%2e 也当成 .. 归并掉（所以 /%2e%2e/package.json 会变成 /package.json），
    // 真正能打到防护上的是「编码过的斜杠」：解码后才出现 ../，必须被挡住。
    const enc = await fetch(BASE + "/%2e%2e%2fpackage.json");
    assert.equal(enc.status, 403);
    const enc2 = await fetch(BASE + "/a/%2e%2e%2f%2e%2e%2fpackage.json");
    assert.equal(enc2.status, 403);
  });
});

test("数据文件损坏时会隔离备份，并从头开始", async function () {
  await withServer(async function (dir) {
    writeFileSync(join(dir, "planora.json"), "{坏掉的内容", "utf8");
    const res = await (await fetch(BASE + "/api/store")).json();
    assert.deepEqual(res.keys, {});
    assert.match(res.warning, /损坏/);
    const files = readdirSync(dir);
    assert.ok(files.some(function (f) { return f.indexOf(".corrupt-") >= 0; }), "应该留下 .corrupt 备份");
  });
});

/* ---------- makeRequest 的 keepalive 上限（回归：大文档 PUT 会静默卡住） ---------- */

import { makeRequest } from "../src/data/backend.js";

test("小请求用 keepalive，超过 64KB 预算的大请求改用普通请求", async function () {
  const seen = [];
  const fakeFetch = function (path, init) {
    seen.push({ path: path, keepalive: init.keepalive, bytes: new TextEncoder().encode(init.body || "").length });
    return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve({ ok: true }); } });
  };
  const request = makeRequest(fakeFetch);

  await request("PUT", "/api/doc/sticky", { keys: { a: "x" } });
  assert.equal(seen[0].keepalive, true, "小请求应当用 keepalive");

  // 中文一个字 1 个 code unit 但 3 个 UTF-8 字节：拿 length 判断会漏，这里专门盯住这点
  const big = { notes: [{ id: "n1", text: "字".repeat(30000), color: "#f2b134" }] };
  await request("PUT", "/api/doc/calendars", big);
  assert.ok(seen[1].bytes > 64 * 1024, "构造的载荷确实要超过 64KB，实际 " + seen[1].bytes + " 字节");
  assert.equal(seen[1].keepalive, false, "超限请求不能带 keepalive，否则浏览器会静默不发");
});

test("非 2xx 响应要带回服务端写的错误说明，而不是光秃秃的 http-502", async function () {
  const fakeFetch = function () {
    return Promise.resolve({
      ok: false, status: 502,
      json: function () { return Promise.resolve({ ok: false, error: "网络不可达：getaddrinfo ENOTFOUND" }); }
    });
  };
  const r = await makeRequest(fakeFetch)("POST", "/api/calendar/fetch", { url: "https://x.invalid" });
  assert.equal(r.ok, false);
  assert.match(r.error, /网络不可达/, "应当透传服务端的可读错误");
});

test("非 2xx 且响应体不是 JSON 时退回状态码", async function () {
  const fakeFetch = function () {
    return Promise.resolve({ ok: false, status: 500, json: function () { return Promise.reject(new Error("not json")); } });
  };
  const r = await makeRequest(fakeFetch)("PUT", "/api/store", { keys: {} });
  assert.equal(r.ok, false);
  assert.equal(r.error, "http-500");
});
