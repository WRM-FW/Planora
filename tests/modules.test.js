import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "src");

function listModules(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(function (entry) { return entry.isFile() && entry.name.endsWith(".js"); })
    .map(function (entry) { return join(entry.parentPath || entry.path, entry.name); });
}

/** main.js 在顶层就会操作 document，属于浏览器入口，不参与本测试。 */
const modules = listModules(srcDir).filter(function (file) {
  return relative(srcDir, file) !== join("main.js");
});

test("src 下每个模块都能被导入，且至少导出一个符号（顺带查错导入路径）", async function () {
  assert.equal(modules.length >= 15, true, "应该能找到全部源码模块，实际 " + modules.length);
  for (const file of modules) {
    const ns = await import("file://" + file.replace(/\\/g, "/"));
    assert.equal(Object.keys(ns).length > 0, true, relative(srcDir, file) + " 没有任何导出");
  }
});

test("入口组合根引用的区域与 index.html 一致", async function () {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(join(here, "..", "index.html"), "utf8");
  ["tools", "band", "summary", "week", "rail", "ledger", "colophon", "dialog-root"].forEach(function (id) {
    assert.equal(html.includes('id="' + id + '"'), true, "index.html 缺少 #" + id);
  });
});

test("一键启动 bat 在仓库根目录：有 exe 先启 exe，源码目录走 Node 启动", async function () {
  const { readFileSync, existsSync } = await import("node:fs");
  const bat = join(here, "..", "一键启动.bat");
  assert.equal(existsSync(bat), true, "缺少 一键启动.bat");
  const text = readFileSync(bat, "utf8");
  assert.equal(text.includes("Planora.exe"), true, "bat 应优先启动同目录的 Planora.exe");
  assert.equal(text.includes("launch.mjs"), true, "bat 在源码目录应走 launch.mjs");
  // 发布包也要带上它，否则解压后没有一键入口
  const release = readFileSync(join(here, "..", "tools", "make-release.mjs"), "utf8");
  assert.equal(release.includes("一键启动.bat"), true, "make-release 应把 一键启动.bat 打进发布包");
});
