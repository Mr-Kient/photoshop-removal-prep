import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const plugin = new URL("../plugin/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", plugin), "utf8"));
assert.equal(manifest.host.app, "PS");
assert.equal(manifest.manifestVersion, 5);
const html = await readFile(new URL(manifest.main, plugin), "utf8");
const script = html.match(/<script src="([^"]+)"><\/script>/)?.[1];
assert.ok(script, "面板 HTML 需要本地脚本入口");
const source = await readFile(new URL(script, plugin), "utf8");

// 用最小宿主替身检查入口与按钮接线。真实的选区读数需在 Photoshop 中复核。
const app = { documents: [] };
const status = {};
let click;
const button = { addEventListener(type, handler) { assert.equal(type, "click"); click = handler; } };
const elements = { status, inspect: button };
const uxp = { entrypoints: { setup({ panels }) {
  assert.deepEqual(Object.keys(panels), manifest.entrypoints.map(entry => entry.id));
} } };
runInNewContext(source, {
  require(name) {
    if (name === "uxp") return uxp;
    assert.equal(name, "photoshop");
    return { app };
  },
  document: { getElementById(id) {
    assert.ok(html.includes(`id="${id}"`) && elements[id], `面板缺少元素 ${id}`);
    return elements[id];
  } }
});
click();
assert.match(status.textContent, /请先打开/);
const doc = { title: "测试.psd", width: 4000, height: 3000, selection: { bounds: null } };
app.documents.push(doc);
app.activeDocument = doc;
click();
assert.match(status.textContent, /当前没有活动选区/);
doc.selection.bounds = { left: 10, top: 20, right: 194, bottom: 146 };
click();
assert.match(status.textContent, /4000 × 3000 px/);
assert.match(status.textContent, /184 × 126 px/);
console.log("通过：清单与面板接线、无文档、无选区、选区尺寸（模拟宿主）");
