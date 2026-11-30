import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const plugin = new URL("../plugin/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", plugin), "utf8"));
assert.equal(manifest.host.app, "PS");
assert.equal(manifest.manifestVersion, 5);
assert.equal(manifest.requiredPermissions.localFileSystem, "request");
const html = await readFile(new URL(manifest.main, plugin), "utf8");
const script = html.match(/<script src="([^"]+)"><\/script>/)?.[1];
assert.ok(script, "面板 HTML 需要本地脚本入口");
const source = await readFile(new URL(script, plugin), "utf8");

// 模拟面板接线及宿主调用顺序。Photoshop 的通道灰度与 PNG 像素另行实机比较。
const app = { documents: [] };
let modal = false;
let nextChannelId = 1;
let folderPicks = 0;
function materialFolder(name, entries = []) {
  const folder = {
    name, entries,
    async getEntries() { return entries.slice(); },
    async createFile(name, { overwrite }) {
      assert.equal(overwrite, false);
      assert.ok(!entries.some(entry => entry.name === name));
      const metadata = { size: 1000, dateCreated: new Date(1), dateModified: new Date(2) };
      return {
        name, folder,
        isFile: true,
        async getMetadata() { return metadata; },
        async moveTo(destination, { newName, overwrite }) {
          assert.equal(destination, folder);
          assert.equal(overwrite, false);
          folder.beforeMove?.(newName);
          if (entries.some(entry => entry.name === newName)) throw new Error("目标已存在");
          this.name = newName;
        },
        async delete() {
          const index = entries.indexOf(this);
          assert.notEqual(index, -1);
          entries.splice(index, 1);
        }
      };
    }
  };
  return folder;
}

const entries = [{ name: "REFERENCE_4.PNG", isFile: true }, { name: "source_9.png", isFile: false }];
const folder = materialFolder("已有残缺组", entries);
const folderChoices = [null, folder];

function sample(id, title, width, height) {
  const doc = { id, title, width, height, channels: [] };
  doc.selection = {
    bounds: null,
    solid: false,
    async save(name) {
      assert.equal(modal, true);
      doc.channels.push({ name, id: nextChannelId++, bounds: this.bounds, solid: this.solid });
    },
    async selectRectangle(bounds, mode, feather) {
      assert.equal(modal, true);
      assert.equal(mode, "replace");
      assert.equal(feather, 0);
      if (doc.failRectangle) throw new Error("设置矩形失败");
      this.bounds = { ...bounds };
      this.solid = true;
    },
    async load(channel) {
      assert.equal(modal, true);
      this.bounds = channel.bounds;
      this.solid = channel.solid;
    },
    async deselect() {
      assert.equal(modal, true);
      this.bounds = null;
      this.solid = false;
    }
  };
  return doc;
}

const core = {
  async executeAsModal(run) {
    assert.equal(modal, false);
    modal = true;
    const original = app.activeDocument;
    let rollback;
    let autoClose;
    const hostControl = {
      async suspendHistory({ documentID }) {
        const doc = app.documents.find(item => item.id === documentID);
        const { bounds, solid } = doc.selection;
        const channels = doc.channels.slice();
        rollback = () => {
          Object.assign(doc.selection, { bounds, solid });
          doc.channels = channels;
        };
      },
      async resumeHistory(_id, commit) {
        if (!commit) rollback();
        rollback = undefined;
      },
      async registerAutoCloseDocument(id) { autoClose = id; },
      async unregisterAutoCloseDocument(id) {
        assert.equal(id, autoClose);
        autoClose = undefined;
      }
    };
    try {
      await run({ hostControl });
    } catch (error) {
      rollback?.();
      throw String(error);
    } finally {
      if (autoClose) {
        app.documents = app.documents.filter(doc => doc.id !== autoClose);
        app.activeDocument = original;
      }
      modal = false;
    }
  }
};

let onDocumentEvent;
const action = {
  addNotificationListener(_events, handler) { onDocumentEvent = handler; },
  async batchPlay([command]) {
    if (command._obj === "fill") {
      assert.equal(modal, true);
      assert.equal(app.activeDocument.selection.bounds, app.activeDocument.expectedTarget);
      assert.equal(command.color.red, 255);
      assert.equal(command.color.grain, 0);
      assert.equal(command.color.blue, 0);
      return [{}];
    }
    if (command._obj === "save") {
      assert.equal(modal, true);
      assert.equal(command.documentID, app.activeDocument.id);
      assert.equal(command.copy, true);
      assert.equal(command.embedProfiles, true);
      const file = command.in._path;
      file.markerOpacity = app.activeDocument.marker?.opacity;
      file.folder.entries.push(file);
      return file.folder.failReference && file.markerOpacity
        ? [{ _obj: "error", message: "参考图保存失败" }]
        : [{}];
    }
    const [reference, documentRef] = command._target;
    const targetDoc = app.documents.find(item => item.id === documentRef._id);
    const index = targetDoc.channels.findIndex(channel => channel.name === reference._name || channel.id === reference._id);
    if (index === -1) return [{ _obj: "error" }];
    const { name, id } = targetDoc.channels[index];
    return [{ alphaChannelOptions: {}, ID: id, channelName: name, itemIndex: index + 1 }];
  }
};

const buttons = {};
let showPanel;
const elements = { status: {}, feedback: {} };
for (const id of ["inspect", "create-group", "check-frame", "export-group", "change-folder", "cancel-adjustment"]) {
  elements[id] = { addEventListener(type, handler) { assert.equal(type, "click"); buttons[id] = handler; } };
}
const uxp = {
  entrypoints: { setup({ panels }) {
    assert.deepEqual(Object.keys(panels), manifest.entrypoints.map(entry => entry.id));
    showPanel = panels.removalPrep.show;
    assert.equal(typeof showPanel, "function", "UXP 面板必须注册显示回调");
  } },
  storage: { localFileSystem: {
    async getFolder() {
      assert.equal(modal, false);
      folderPicks++;
      assert.ok(folderChoices.length, "没有待选素材目录");
      return folderChoices.shift();
    },
    createSessionToken(file) { return file; }
  } }
};
runInNewContext(source, {
  require(name) {
    if (name === "uxp") return uxp;
    assert.equal(name, "photoshop");
    return { app, core, action, constants: {
      SelectionType: { REPLACE: "replace" },
      BlendMode: { NORMAL: "normal" },
      Intent: { RELATIVECOLORIMETRIC: "relativeColorimetric" },
      BitsPerChannelType: { EIGHT: 8 }
    } };
  },
  document: { getElementById(id) {
    assert.ok(html.includes(`id="${id}"`) && elements[id], `面板缺少元素 ${id}`);
    return elements[id];
  } }
});

const { status, feedback } = elements;
const inspect = buttons.inspect;
const create = buttons["create-group"];
const check = buttons["check-frame"];
const cancel = buttons["cancel-adjustment"];
showPanel();
assert.match(status.textContent, /请先打开/);

const doc = sample(1, "测试.psd", 4000, 3000);
app.documents.push(doc);
app.activeDocument = doc;
inspect();
assert.match(status.textContent, /当前没有活动选区/);
await create();
assert.match(feedback.textContent, /请先在画布上建立/);
assert.equal(folderPicks, 0);

const target = { left: 1000, top: 900, right: 1800, bottom: 1500 };
doc.selection.bounds = target;
inspect();
assert.match(status.textContent, /测试\.psd/);
assert.match(status.textContent, /4000 × 3000 px/);
assert.match(status.textContent, /800 × 600 px/);

await create();
assert.match(feedback.textContent, /已取消选择素材目录/);
assert.equal(doc.channels.length, 0);
assert.equal(doc.selection.bounds, target);

const secondDoc = sample(2, "广色域.psd", 4200, 3200);
app.documents.push(secondDoc);
app.activeDocument = secondDoc;
inspect();
assert.equal(status.textContent, "广色域.psd\n画布 4200 × 3200 px\n当前没有活动选区");
app.activeDocument = doc;
onDocumentEvent("select");

const building = create();
await create();
await building;
assert.equal(folderPicks, 2);
assert.equal(doc.channels.length, 1);
assert.equal(doc.channels[0].name, "AI_MASK5");
assert.equal(doc.channels[0].bounds, target);
assert.equal(doc.channels[0].solid, false);
assert.match(feedback.textContent, /1600 × 1200 px/);
assert.equal(elements["create-group"].disabled, true);

const valid = { left: 440, top: 540, right: 2280, bottom: 1800 };
for (const [bounds, solid, expected] of [
  [null, false, /没有取景框/],
  [valid, false, /无羽化/],
  [{ ...valid, left: -1 }, true, /位于画布内/],
  [{ ...valid, right: 1799 }, true, /截到了目标/],
  [valid, true, /取景框有效 · 1840 × 1260 px/]
]) {
  Object.assign(doc.selection, { bounds, solid });
  await check();
  assert.match(feedback.textContent, expected);
  assert.equal(doc.selection.bounds, bounds);
  assert.equal(doc.selection.solid, solid);
}

const actualChannel = doc.channels[0];
doc.channels[0] = { ...actualChannel, id: nextChannelId++ };
await check();
assert.match(feedback.textContent, /找不到本组/);
doc.channels[0] = actualChannel;
actualChannel.bounds = { ...target, right: 1799 };
await check();
assert.match(feedback.textContent, /目标范围已变化/);
assert.equal(doc.selection.bounds, valid);
actualChannel.bounds = target;

app.activeDocument = secondDoc;
onDocumentEvent("select");
assert.doesNotMatch(feedback.textContent, /AI_MASK5/);
await cancel();
assert.equal(secondDoc.channels.length, 0);
assert.equal(secondDoc.selection.bounds, null);
app.activeDocument = doc;
onDocumentEvent("select");
assert.match(feedback.textContent, /第 5 组/);
await cancel();
assert.equal(doc.selection.bounds, target);
assert.equal(doc.selection.solid, false);
assert.equal(doc.channels.length, 1);

const edge = { left: 0, top: 0, right: 801, bottom: 601 };
doc.selection.bounds = edge;
doc.failRectangle = true;
await create();
assert.match(feedback.textContent, /设置矩形失败/);
assert.equal(doc.channels.length, 1);
assert.equal(doc.selection.bounds, edge);

doc.failRectangle = false;
await create();
assert.equal(folderPicks, 2);
assert.equal(doc.channels[1].name, "AI_MASK6");
assert.equal(doc.selection.bounds.left, 0);
assert.equal(doc.selection.bounds.top, 0);
assert.equal(doc.selection.bounds.right, 1202);
assert.equal(doc.selection.bounds.bottom, 902);
assert.equal(entries.length, 2);

const exportGroup = buttons["export-group"];
let copyId = 10;
doc.bitsPerChannel = 16;
doc.colorProfileName = "Adobe RGB (1998)";
async function duplicate(name, mergeLayersOnly) {
  const doc = this;
  assert.equal(modal, true);
  assert.equal(mergeLayersOnly, true);
  const copy = sample(copyId++, name, doc.width, doc.height);
  copy.bitsPerChannel = doc.bitsPerChannel;
  copy.colorProfileName = doc.colorProfileName;
  copy.channels.getByName = channelName => doc.channels.find(channel => channel.name === channelName);
  copy.expectedTarget = doc.channels.find(channel => name.endsWith(`第 ${channel.name.slice(7)} 组`)).bounds;
  copy.componentChannels = [];
  copy.crop = async frame => {
    // 宿主返回的选区对象可能用原型访问器暴露边界。裁剪接收自有坐标字段。
    assert.equal(Object.hasOwn(frame, "left"), true);
    copy.width = frame.right - frame.left;
    copy.height = frame.bottom - frame.top;
  };
  copy.convertProfile = async (profile, intent, blackPoint, dither) => {
    assert.equal(intent, "relativeColorimetric");
    assert.equal(blackPoint, true);
    assert.equal(dither, true);
    copy.colorProfileName = profile;
  };
  copy.createPixelLayer = async ({ name }) => (copy.marker = { name, visible: true });
  app.documents.push(copy);
  app.activeDocument = copy;
  return copy;
}
doc.duplicate = duplicate;

doc.selection.bounds = null;
await exportGroup();
assert.match(feedback.textContent, /没有取景框/);
assert.equal(entries.length, 2);
assert.equal(app.documents.length, 2);

const finalFrame = { left: 0, top: 0, right: 1840, bottom: 1260 };
doc.selection.bounds = Object.create(finalFrame);
folder.failReference = true;
await exportGroup();
assert.match(feedback.textContent, /参考图保存失败/);
assert.equal(entries.length, 2);
assert.equal(app.documents.length, 2);
assert.equal(elements["export-group"].disabled, false);

folder.failReference = false;
const exporting = exportGroup();
await exportGroup();
await exporting;
const copy = app.activeDocument;
assert.equal(app.documents.length, 3);
assert.equal(copy.width, 1840);
assert.equal(copy.height, 1260);
assert.equal(copy.bitsPerChannel, 8);
assert.equal(copy.colorProfileName, "sRGB IEC61966-2.1");
assert.equal(copy.marker.visible, false);
assert.equal(copy.marker.blendMode, "normal");
assert.equal(doc.bitsPerChannel, 16);
assert.equal(doc.colorProfileName, "Adobe RGB (1998)");
assert.equal(doc.selection.bounds.right, 1840);
assert.equal(doc.channels[1].bounds, edge);
assert.equal(entries.length, 4);
assert.equal(entries[2].name, "source_6.png");
assert.equal(entries[2].markerOpacity, undefined);
assert.equal(entries[3].name, "reference_6.png");
assert.equal(entries[3].markerOpacity, 35);
assert.match(feedback.textContent, /第 6 组已导出 · 1840 × 1260 px/);
app.activeDocument = doc;
onDocumentEvent("select");
assert.equal(elements["export-group"].disabled, true);

const changeFolder = buttons["change-folder"];
const partial = materialFolder("冲突测试目录", [{ name: "reference_4.png", isFile: true, bytes: "旧参考图" }]);
const retry = materialFolder("重试目录");
const photo = sample(3, "摄影样片.psd", 4000, 3000);
Object.assign(photo, { duplicate, bitsPerChannel: 8, colorProfileName: "sRGB IEC61966-2.1" });
app.documents.push(photo);
app.activeDocument = photo;
photo.selection.bounds = target;
folderChoices.push(partial);
await create();
const mask = photo.channels[0];
assert.equal(mask.name, "AI_MASK5");
const lateSource = { name: "SOURCE_5.PNG", isFile: true, bytes: "其他来源" };
partial.entries.push(lateSource);
await exportGroup();
assert.match(feedback.textContent, /素材目录已有 SOURCE_5\.PNG.*更换素材目录/);
assert.deepEqual(partial.entries.map(file => file.bytes), ["旧参考图", "其他来源"]);

folderChoices.push(null, partial, retry);
await changeFolder();
assert.match(feedback.textContent, /已取消更换/);
await changeFolder();
assert.match(feedback.textContent, /素材目录已有 SOURCE_5\.PNG/);
assert.match(feedback.textContent, /素材目录：冲突测试目录/);
const retainedFrame = photo.selection.bounds;
await changeFolder();
assert.match(feedback.textContent, /素材目录：重试目录/);
assert.equal(photo.channels[0], mask);
assert.equal(photo.selection.bounds, retainedFrame);

const beforeRetry = app.documents.slice();
retry.beforeMove = name => {
  if (name.startsWith("reference_")) throw new Error("参考图发布失败");
};
await exportGroup();
assert.match(feedback.textContent, /参考图发布失败/);
assert.deepEqual(retry.entries, []);
assert.deepEqual(app.documents, beforeRetry);
assert.equal(app.activeDocument, photo);
assert.equal(photo.channels[0], mask);

const rival = { name: "reference_5.png", isFile: true, bytes: "发布时出现" };
retry.beforeMove = name => {
  if (name === rival.name) retry.entries.push(rival);
};
await exportGroup();
assert.match(feedback.textContent, /素材目录已有 reference_5\.png/);
assert.deepEqual(retry.entries, [rival]);
assert.deepEqual(app.documents, beforeRetry);
assert.equal(photo.selection.bounds, retainedFrame);
retry.entries.pop();

const replacement = {
  name: "source_5.png", isFile: true, bytes: "外部替换",
  async getMetadata() { return { size: 50, dateCreated: new Date(3), dateModified: new Date(3) }; }
};
retry.beforeMove = name => {
  if (name !== "reference_5.png") return;
  const index = retry.entries.findIndex(file => file.name === replacement.name);
  assert.notEqual(index, -1);
  retry.entries[index] = replacement;
  throw new Error("参考图发布期间原图被替换");
};
await exportGroup();
assert.match(feedback.textContent, /参考图发布期间原图被替换/);
assert.match(feedback.textContent, /以下文件未能自动清理，请检查目录：source_5\.png/);
assert.deepEqual(retry.entries, [replacement]);
assert.deepEqual(app.documents, beforeRetry);
retry.entries.pop();
delete retry.beforeMove;
await exportGroup();
assert.match(feedback.textContent, /第 5 组已导出/);
assert.deepEqual(retry.entries.map(file => file.name), ["source_5.png", "reference_5.png"]);
assert.equal(photo.channels[0], mask);

const empty = materialFolder("连续两组");
const original = sample(4, "连续两组.psd", 4000, 3000);
Object.assign(original, { duplicate, bitsPerChannel: 8, colorProfileName: "sRGB IEC61966-2.1" });
app.documents.push(original);
app.activeDocument = original;
original.selection.bounds = target;
folderChoices.push(empty);
await create();
await exportGroup();
const firstCopy = app.activeDocument;
const firstPair = empty.entries.slice();
assert.deepEqual([firstCopy.width, firstCopy.height], [1600, 1200]);

app.activeDocument = original;
original.selection.bounds = edge;
await create();
empty.failReference = true;
await exportGroup();
assert.deepEqual(empty.entries, firstPair);
assert.ok(app.documents.includes(firstCopy));
empty.failReference = false;
const secondExport = exportGroup();
assert.equal(elements["export-group"].disabled, true);
assert.equal(elements["change-folder"].disabled, true);
assert.match(feedback.textContent, /正在导出/);
await exportGroup();
await secondExport;
const secondCopy = app.activeDocument;
assert.deepEqual(original.channels.map(channel => channel.name), ["AI_MASK1", "AI_MASK2"]);
assert.deepEqual(empty.entries.map(file => file.name), ["source_1.png", "reference_1.png", "source_2.png", "reference_2.png"]);
assert.equal(empty.entries[0], firstPair[0]);
assert.equal(empty.entries[1], firstPair[1]);
assert.ok(app.documents.includes(firstCopy));
assert.match(firstCopy.title, /第 1 组/);
assert.deepEqual([firstCopy.width, firstCopy.height], [1600, 1200]);
assert.match(secondCopy.title, /第 2 组/);
assert.deepEqual([secondCopy.width, secondCopy.height], [1202, 902]);
assert.equal(folderChoices.length, 0);

console.log("通过：面板接线、建组与取景、多组导出、同名保护、失败回滚及换目录重试（模拟宿主）");
