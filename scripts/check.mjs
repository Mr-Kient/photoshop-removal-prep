import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import promptPresets from "../plugin/prompt-presets.js";
import customPromptStore from "../plugin/custom-prompt-store.js";

const plugin = new URL("../plugin/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", plugin), "utf8"));
const packageInfo = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(manifest.host.app, "PS");
assert.equal(manifest.manifestVersion, 5);
assert.equal(manifest.version, packageInfo.version);
assert.equal(manifest.requiredPermissions.localFileSystem, "request");
assert.equal(manifest.requiredPermissions.clipboard, "readAndWrite");
const html = await readFile(new URL(manifest.main, plugin), "utf8");
assert.match(html, /<sp-body id="prompt-feedback" aria-live="polite">/);
const script = html.match(/<script src="([^"]+)"><\/script>/)?.[1];
assert.ok(script, "面板 HTML 需要本地脚本入口");
const source = await readFile(new URL(script, plugin), "utf8");
const promptSpec = await readFile(new URL("../docs/prompt-library/specification.md", import.meta.url), "utf8");
const expectedPromptBody = promptSpec.match(/```text\r?\n([\s\S]*?)\r?\n```/)?.[1].replace(/\r\n/g, "\n");
assert.ok(expectedPromptBody, "规格中需要有用于比对的英文正文");
assert.deepEqual(promptPresets, [{
  id: "red-region-inpainting",
  summary: "按红色标记移除人物、物体及其阴影和倒影",
  body: expectedPromptBody
}]);

const formats = { utf8: Symbol("utf8") };
function dataFolder(name, entries = []) {
  return {
    name, entries, isFolder: true,
    async getEntries() {
      if (this.failRead) throw new Error("目录不可读");
      return entries.slice();
    },
    async createFolder(name) {
      assert.ok(!entries.some(entry => entry.name === name));
      const folder = dataFolder(name);
      entries.push(folder);
      return folder;
    },
    async createFile(name, { overwrite }) {
      assert.equal(overwrite, false);
      assert.ok(!entries.some(entry => entry.name === name));
      const file = dataFile(name);
      entries.push(file);
      file.write = async (content, { format }) => {
        assert.equal(format, formats.utf8);
        await this.beforeWrite?.(file, content);
        file.content = content;
      };
      file.moveTo = async (destination, options) => {
        assert.equal(destination, this);
        assert.equal(options.overwrite, false);
        this.beforeMove?.(options.newName);
        if (entries.some(entry => entry.name === options.newName)) throw new Error("目标已存在");
        file.name = options.newName;
        this.afterMove?.(file);
      };
      file.delete = async () => {
        assert.ok(entries.includes(file));
        entries.splice(entries.indexOf(file), 1);
      };
      return file;
    }
  };
}

function dataFile(name, content) {
  return {
    name, content, isFile: true,
    async read({ format }) {
      assert.equal(format, formats.utf8);
      if (this.failRead) throw new Error("文件不可读");
      return this.content;
    }
  };
}

function dataStorage(root) {
  return { formats, localFileSystem: { async getDataFolder() { return root; } } };
}

function record(sequence, summary, body) {
  return { schemaVersion: 1, id: `custom-${sequence}`, summary, body };
}

function recordFile(sequence, summary, body) {
  return dataFile(`${sequence}.json`, JSON.stringify(record(sequence, summary, body)));
}

const sampleA = record(1, "清理地面杂物", "移除标记区域内的杂物。\n\n  保留地砖接缝和原有光照。\n");
const sampleB = record(2, "保留招牌文字", 'Keep the sign "A\\B" intact.\nPreserve the surrounding texture.');
const root = dataFolder("plugin-data");
const storageForRecordTest = dataStorage(root);
const { createCustomPromptStore } = customPromptStore;
let store = createCustomPromptStore(storageForRecordTest, promptPresets);
assert.deepEqual(await store.load(), { entries: [], skippedCount: 0 });
assert.deepEqual(root.entries, [], "读取空库不应创建目录");
await assert.rejects(store.append("  ", sampleA.body), /请输入摘要/);
await assert.rejects(store.append("A\nB", sampleA.body), /单行/);
await assert.rejects(store.append(sampleA.summary, "\n \t"), /请输入提示词正文/);
await assert.rejects(store.append(` ${promptPresets[0].summary} `, sampleA.body), /已有同名/);
assert.deepEqual(root.entries, [], "输入不合法时不创建目录");
assert.deepEqual(await store.append(` ${sampleA.summary} `, sampleA.body), sampleA);
assert.deepEqual(await store.append(sampleB.summary, sampleB.body), sampleB);
const customDirectory = root.entries[0];
assert.equal(customDirectory.name, "custom-prompts");
assert.deepEqual(customDirectory.entries.map(entry => entry.name), ["1.json", "2.json"]);
store = createCustomPromptStore(storageForRecordTest, promptPresets);
assert.deepEqual(await store.load(), { entries: [sampleA, sampleB], skippedCount: 0 });
await assert.rejects(store.append(` ${sampleB.summary} `, sampleA.body), /已有同名/);
assert.deepEqual(await store.load(), { entries: [sampleA, sampleB], skippedCount: 0 });

const tenth = record(10, "第十条", "同一正文");
const corrupt = dataFile("11.json", "{broken");
const unknown = dataFile("12.json", JSON.stringify({ ...record(12, "未知版本", "正文"), schemaVersion: 2 }));
const wrongId = dataFile("13.json", JSON.stringify(record(14, "错误 ID", "正文")));
customDirectory.entries.unshift(recordFile(10, tenth.summary, tenth.body));
customDirectory.entries.push(corrupt, unknown, wrongId, dataFile(".pending-abandoned.json", "{broken"));
const expectedRecords = [sampleA, sampleB, tenth];
assert.deepEqual(await store.load(), { entries: expectedRecords, skippedCount: 3 });
assert.deepEqual(await store.load(), { entries: expectedRecords, skippedCount: 3 });
const colliding = record(14, "另一条同时保存的记录", "已有正文");
customDirectory.beforeMove = name => {
  assert.equal(name, "14.json", "损坏文件也占用序号");
  customDirectory.entries.push(recordFile(14, colliding.summary, colliding.body));
  delete customDirectory.beforeMove;
};
const appended = record(15, "新记录", tenth.body);
assert.deepEqual(await store.append(appended.summary, appended.body), appended);
assert.deepEqual(await store.load(), { entries: [...expectedRecords, colliding, appended], skippedCount: 3 });
assert.ok(customDirectory.entries.includes(corrupt) && customDirectory.entries.includes(unknown) && customDirectory.entries.includes(wrongId));
assert.equal(corrupt.content, "{broken");
assert.deepEqual(customDirectory.entries.filter(file => file.name.startsWith(".pending")).map(file => file.name), [".pending-abandoned.json"]);
assert.equal(promptPresets[0].body, expectedPromptBody);
assert.equal(promptPresets.length, 1);

// 阶段三：在真实存储模块的写入、读回和发布边界注入异常。
function promptRecoveryFixture() {
  const original = recordFile(1, sampleA.summary, sampleA.body);
  const directory = dataFolder("custom-prompts", [original]);
  const root = dataFolder("plugin-data", [directory]);
  const storage = dataStorage(root);
  return { original, directory, root, storage, store: createCustomPromptStore(storage, promptPresets) };
}

async function assertRecovered({ original, directory, storage }) {
  assert.equal(directory.entries[0], original);
  assert.equal(original.content, JSON.stringify(sampleA));
  assert.deepEqual(directory.entries.map(file => file.name), ["1.json", "2.json"]);
  assert.deepEqual(await createCustomPromptStore(storage, promptPresets).load(), {
    entries: [sampleA, sampleB], skippedCount: 0
  });
}

for (const interruption of ["write", "read-back", "before-move"]) {
  const fixture = promptRecoveryFixture();
  const { directory, store } = fixture;
  if (interruption === "write") {
    directory.beforeWrite = file => {
      file.content = "{partial";
      throw new Error("写入中断");
    };
  } else if (interruption === "read-back") {
    directory.beforeWrite = file => { file.failRead = true; };
  } else {
    directory.beforeMove = () => { throw new Error("发布前中断"); };
  }
  await assert.rejects(store.append(sampleB.summary, sampleB.body));
  assert.deepEqual(directory.entries.map(file => file.name), ["1.json"], "确定失败后清理待提交文件");
  assert.deepEqual(await store.load(), { entries: [sampleA], skippedCount: 0 });
  delete directory.beforeWrite;
  delete directory.beforeMove;
  assert.deepEqual(await store.append(sampleB.summary, sampleB.body), sampleB);
  await assertRecovered(fixture);
}

{
  const fixture = promptRecoveryFixture();
  fixture.directory.afterMove = () => { throw new Error("发布成功响应丢失"); };
  assert.deepEqual(await fixture.store.append(sampleB.summary, sampleB.body), sampleB);
  await assertRecovered(fixture);
}

{
  const fixture = promptRecoveryFixture();
  const { directory, store } = fixture;
  directory.beforeMove = () => {
    directory.failRead = true;
    throw new Error("发布前中断，目录暂时不可读");
  };
  await assert.rejects(store.append(sampleB.summary, sampleB.body));
  const pending = directory.entries.find(file => file.name.startsWith(".pending-"));
  assert.ok(pending, "结果不明确时保留待提交文件");
  await assert.rejects(store.append(sampleB.summary, sampleB.body));
  assert.deepEqual(directory.entries, [fixture.original, pending]);
  delete directory.beforeMove;
  directory.failRead = false;
  assert.deepEqual(await store.load(), { entries: [sampleA], skippedCount: 0 });
  assert.deepEqual(await store.append(sampleB.summary, sampleB.body), sampleB);
  await assertRecovered(fixture);
}

for (const unavailable of ["directory", "target"]) {
  const fixture = promptRecoveryFixture();
  const { directory, store } = fixture;
  directory.afterMove = file => {
    (unavailable === "directory" ? directory : file).failRead = true;
    throw new Error("已经发布，无法核实结果");
  };
  await assert.rejects(store.append(sampleB.summary, sampleB.body));
  assert.deepEqual(directory.entries.map(file => file.name), ["1.json", "2.json"]);
  const published = directory.entries[1];
  delete directory.afterMove;
  await assert.rejects(store.append(sampleB.summary, sampleB.body), "结果仍无法确认时禁止再次发布");
  assert.deepEqual(directory.entries, [fixture.original, published]);
  directory.failRead = false;
  published.failRead = false;
  assert.deepEqual(await store.append(` ${sampleB.summary} `, sampleB.body), sampleB);
  assert.equal(directory.entries[1], published, "恢复时使用已发布记录");
  await assertRecovered(fixture);
}

{
  const fixture = promptRecoveryFixture();
  const sampleC = record(3, "第三套提示词", sampleA.body);
  assert.deepEqual(await Promise.all([
    fixture.store.append(sampleB.summary, sampleB.body),
    fixture.store.append(sampleC.summary, sampleC.body)
  ]), [sampleB, sampleC]);
  assert.deepEqual(await fixture.store.load(), { entries: [sampleA, sampleB, sampleC], skippedCount: 0 });
  assert.deepEqual(fixture.directory.entries.map(file => file.name), ["1.json", "2.json", "3.json"]);
}

// 模拟面板接线及宿主调用顺序。Photoshop 的通道灰度与 PNG 像素另行实机比较。
const app = { documents: [] };
let modal = false;
let nextChannelId = 1;
let folderPicks = 0;
let historySuspensions = 0;
let channelLoads = 0;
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
      channelLoads++;
      if (doc.failLoad) throw new Error("宿主无法载入通道");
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
        assert.equal(rollback, undefined, "文档历史不能嵌套暂停");
        historySuspensions++;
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
let subscribedEvents;
const action = {
  addNotificationListener(events, handler) {
    subscribedEvents = events;
    onDocumentEvent = handler;
  },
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

const timers = new Map();
let nextTimer = 0;
function flushTimers() {
  for (const [id, callback] of timers) {
    timers.delete(id);
    callback();
  }
}
function loadPanel(presets, navigator = {}, dataRoot = dataFolder("plugin-data")) {
  const buttons = {};
  let showPanel;
  let focusedId;
  const rows = [];
  const listChildren = [];
  const elements = {
    status: {}, feedback: {}, "repair-preview": { style: {} }, "preview-bounds": {},
    "main-view": { style: {} }, "prompt-library-view": { style: {} },
    "prompt-feedback": {}, "prompt-storage-feedback": {},
    "prompt-form-view": { style: {} }, "prompt-form-feedback": { style: {} },
    "prompt-saved-feedback": { style: {} },
    "prompt-summary-error": { style: {} }, "prompt-body-error": { style: {} },
    "prompt-list": {
      scrollTop: 0,
      clientHeight: 120,
      get scrollHeight() { return listChildren.length * 40; },
      getBoundingClientRect() { return { top: 0 }; },
      get firstChild() { return listChildren[0]; },
      appendChild(node) {
        listChildren.push(node);
        if (node.role === "button") rows.push(node);
      },
      removeChild(node) {
        listChildren.splice(listChildren.indexOf(node), 1);
        if (node.role === "button") rows.splice(rows.indexOf(node), 1);
      }
    }
  };
  for (const id of [
    "inspect", "create-group", "check-frame", "export-group", "change-folder", "cancel-adjustment",
    "expand-frame", "preview-rectangle", "apply-rectangle", "cancel-repair",
    "open-prompt-library", "close-prompt-library", "retry-prompt-load", "add-prompt", "save-prompt", "cancel-prompt"
  ]) {
    elements[id] = {
      style: {},
      focus() { focusedId = id; },
      addEventListener(type, handler) {
        assert.equal(type, "click");
        assert.equal(buttons[id], undefined, `${id} 不应重复绑定点击事件`);
        buttons[id] = handler;
      }
    };
  }
  for (const id of ["prompt-summary", "prompt-body"]) {
    let onInput;
    elements[id] = {
      value: "", disabled: false,
      focus() { focusedId = id; },
      setAttribute(name, value) { this[name] = value; },
      removeAttribute(name) { delete this[name]; },
      addEventListener(type, handler) {
        assert.equal(type, "input");
        assert.equal(onInput, undefined, `${id} 不应重复绑定输入事件`);
        onInput = handler;
      },
      enter(value) { this.value = value; onInput(); }
    };
  }
  const uxp = {
    entrypoints: { setup({ panels }) {
      assert.deepEqual(Object.keys(panels), manifest.entrypoints.map(entry => entry.id));
      showPanel = panels.removalPrep.show;
      assert.equal(typeof showPanel, "function", "UXP 面板必须注册显示回调");
    } },
    storage: { formats, localFileSystem: {
      async getDataFolder() { return dataRoot; },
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
    navigator,
    setTimeout(callback) {
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    clearTimeout(id) { timers.delete(id); },
    require(name) {
      if (name === "./prompt-presets.js") return presets;
      if (name === "./custom-prompt-store.js") return customPromptStore;
      if (name === "uxp") return uxp;
      assert.equal(name, "photoshop");
      return { app, core, action, constants: {
        SelectionType: { REPLACE: "replace" },
        BlendMode: { NORMAL: "normal" },
        Intent: { RELATIVECOLORIMETRIC: "relativeColorimetric" },
        BitsPerChannelType: { EIGHT: 8 }
      } };
    },
    document: {
      getElementById(id) {
        assert.ok(html.includes(`id="${id}"`) && elements[id], `面板缺少元素 ${id}`);
        return elements[id];
      },
      createElement(tag) {
        assert.equal(tag, "div");
        const handlers = {};
        return {
          setAttribute(name, value) { this[name] = value; },
          focus() { focusedId = this.id; },
          getBoundingClientRect() {
            return { top: listChildren.indexOf(this) * 40 - elements["prompt-list"].scrollTop };
          },
          addEventListener(type, handler) {
            assert.equal(handlers[type], undefined, `提示词行不应重复绑定 ${type} 事件`);
            handlers[type] = handler;
          },
          click() { return handlers.click(); },
          keydown(key, repeat = false) {
            let prevented = false;
            const result = handlers.keydown({ key, repeat, preventDefault() { prevented = true; } });
            assert.equal(prevented, key === "Enter" || key === " ");
            return result;
          }
        };
      }
    }
  });
  return { buttons, elements, rows, listChildren, showPanel, get focusedId() { return focusedId; } };
}

const extraPreset = { id: "another-prompt", summary: "第二条测试摘要", body: "Second test prompt." };
const fixturePresets = [...promptPresets, extraPreset];
const clipboardWrites = [];
let clipboardAccesses = 0;
let clipboardWrite;
const navigatorWithClipboard = {
  get clipboard() {
    clipboardAccesses++;
    return clipboard;
  }
};
const clipboard = {
  async setContent(content) {
    assert.equal(Object.keys(content).length, 1);
    assert.equal(typeof content["text/plain"], "string");
    clipboardWrites.push(content["text/plain"]);
    await clipboardWrite;
  }
};
const fixturePanel = loadPanel(fixturePresets, navigatorWithClipboard);
await fixturePanel.buttons["open-prompt-library"]();
const [firstRow, secondRow] = fixturePanel.rows;
const fixtureFeedback = fixturePanel.elements["prompt-feedback"];
assert.deepEqual(fixturePanel.rows.map(row => row.textContent), fixturePresets.map(entry => entry.summary));
const promptsByRowId = new Map(fixturePresets.map(entry => [`prompt-${entry.id}`, entry]));
assert.deepEqual(fixturePanel.rows.map(row => promptsByRowId.get(row.id)), fixturePresets);
assert.equal(clipboardAccesses, 0);
await firstRow.click();
assert.equal(fixtureFeedback.textContent, "已复制提示词");
await secondRow.click();
assert.equal(fixtureFeedback.textContent, "已复制提示词");
assert.deepEqual(clipboardWrites.splice(0), [expectedPromptBody, extraPreset.body]);

let rejectWrite;
clipboardWrite = new Promise((_resolve, reject) => { rejectWrite = reject; });
const failedCopy = secondRow.click();
assert.equal(fixtureFeedback.textContent, "");
assert.ok(fixturePanel.rows.every(row => row["aria-disabled"] === "true"));
rejectWrite(new Error("剪贴板权限被拒绝"));
await failedCopy;
assert.equal(fixtureFeedback.textContent, "复制失败，请再点一次重试");
assert.equal(fixturePanel.elements["prompt-library-view"].style.display, "flex");
assert.ok(fixturePanel.rows.every(row => row["aria-disabled"] === "false"));

let finishWrite;
clipboardWrite = new Promise(resolve => { finishWrite = resolve; });
const retriedCopy = secondRow.click();
await secondRow.click();
await firstRow.click();
await firstRow.keydown("Enter");
assert.deepEqual(clipboardWrites, [extraPreset.body, extraPreset.body]);
assert.equal(fixtureFeedback.textContent, "");
finishWrite();
await retriedCopy;
assert.equal(fixtureFeedback.textContent, "已复制提示词");
assert.ok(fixturePanel.rows.every(row => row["aria-disabled"] === "false"));
fixturePanel.buttons["close-prompt-library"]();
await fixturePanel.buttons["open-prompt-library"]();
assert.equal(fixtureFeedback.textContent, "");
await fixturePanel.rows[0].keydown("Enter", true);
await fixturePanel.rows[0].keydown("Escape");
await fixturePanel.rows[0].keydown(" ");
assert.deepEqual(clipboardWrites.splice(0), [extraPreset.body, extraPreset.body, expectedPromptBody]);

const noClipboardPanel = loadPanel(promptPresets);
await noClipboardPanel.buttons["open-prompt-library"]();
await noClipboardPanel.rows[0].click();
assert.equal(noClipboardPanel.elements["prompt-feedback"].textContent, "复制失败，请再点一次重试");
assert.equal(noClipboardPanel.rows[0]["aria-disabled"], "false");

const customPanel = loadPanel(promptPresets, navigatorWithClipboard, root);
const pendingLoad = customPanel.buttons["open-prompt-library"]();
assert.equal(customPanel.elements["add-prompt"].disabled, true);
assert.deepEqual(customPanel.rows.map(row => row.id), [`prompt-${promptPresets[0].id}`]);
await customPanel.rows[0].click();
await pendingLoad;
assert.equal(customPanel.elements["add-prompt"].disabled, false);
assert.deepEqual(customPanel.listChildren.filter(node => !node.role).map(node => node.textContent), ["内置", "自定义"]);
assert.deepEqual(customPanel.rows.map(row => row.id), [...promptPresets, ...expectedRecords, colliding, appended].map(entry => `prompt-${entry.id}`));
assert.equal(customPanel.elements["prompt-storage-feedback"].textContent, "3 条自定义提示词未加载");
await customPanel.rows[1].click();
await customPanel.rows[2].keydown("Enter");
customPanel.buttons["close-prompt-library"]();
await customPanel.buttons["open-prompt-library"]();
assert.equal(customPanel.rows.length, 6);
await customPanel.rows[1].keydown(" ");
assert.deepEqual(clipboardWrites.splice(0), [expectedPromptBody, sampleA.body, sampleB.body, sampleA.body]);

const emptyPanel = loadPanel(promptPresets, navigatorWithClipboard);
await emptyPanel.buttons["open-prompt-library"]();
assert.deepEqual(emptyPanel.listChildren.filter(node => !node.role).map(node => node.textContent), ["内置"]);
assert.equal(emptyPanel.elements["prompt-storage-feedback"].textContent, "");

root.failRead = true;
const unreadablePanel = loadPanel(promptPresets, navigatorWithClipboard, root);
await unreadablePanel.buttons["open-prompt-library"]();
assert.equal(unreadablePanel.elements["prompt-storage-feedback"].textContent, "无法读取自定义提示词");
assert.equal(unreadablePanel.elements["add-prompt"].disabled, true);
assert.equal(unreadablePanel.elements["retry-prompt-load"].style.display, "flex");
unreadablePanel.buttons["add-prompt"]();
assert.notEqual(unreadablePanel.elements["prompt-form-view"].style.display, "flex");
await unreadablePanel.rows[0].click();
assert.deepEqual(clipboardWrites.splice(0), [expectedPromptBody]);
root.failRead = false;
customDirectory.failRead = true;
await unreadablePanel.buttons["retry-prompt-load"]();
assert.equal(unreadablePanel.elements["prompt-storage-feedback"].textContent, "无法读取自定义提示词");
assert.equal(unreadablePanel.elements["add-prompt"].disabled, true);
assert.equal(unreadablePanel.rows.length, 1);
customDirectory.failRead = false;
const retryLoad = unreadablePanel.buttons["retry-prompt-load"]();
unreadablePanel.buttons["close-prompt-library"]();
await retryLoad;
assert.equal(unreadablePanel.elements["main-view"].style.display, "flex");
assert.equal(unreadablePanel.rows.length, 1);
await unreadablePanel.buttons["open-prompt-library"]();
assert.equal(unreadablePanel.rows.length, 6);
assert.equal(unreadablePanel.elements["prompt-storage-feedback"].textContent, "3 条自定义提示词未加载");
assert.equal(unreadablePanel.elements["add-prompt"].disabled, false);
const healthyRecords = [...promptPresets, ...expectedRecords, colliding, appended];
for (let attempt = 0; attempt < 3; attempt++) {
  await unreadablePanel.buttons["retry-prompt-load"]();
  assert.deepEqual(unreadablePanel.rows.map(row => row.id), healthyRecords.map(entry => `prompt-${entry.id}`));
  await unreadablePanel.rows[1].click();
  assert.deepEqual(clipboardWrites.splice(0), [sampleA.body]);
}
assert.equal(corrupt.content, "{broken");
assert.equal(JSON.parse(unknown.content).schemaVersion, 2);
assert.equal(JSON.parse(wrongId.content).id, "custom-14");
assert.ok([corrupt, unknown, wrongId].every(file => customDirectory.entries.includes(file)));

const repairedRecords = [record(11, "修复的记录", "正文 11"), record(12, "恢复的旧版本记录", "正文 12"),
  record(13, "修正的 ID", "正文 13")];
[corrupt, unknown, wrongId].forEach((file, index) => { file.content = JSON.stringify(repairedRecords[index]); });

// 复制尚未结束时重试读取并重绘，新的行也必须遵守同一复制锁。
clipboardWrite = new Promise(resolve => { finishWrite = resolve; });
const copyDuringReload = unreadablePanel.rows[0].click();
await unreadablePanel.buttons["retry-prompt-load"]();
const repairedLibrary = [...promptPresets, ...expectedRecords, ...repairedRecords, colliding, appended];
assert.deepEqual(unreadablePanel.rows.map(row => row.id), repairedLibrary.map(entry => `prompt-${entry.id}`));
assert.equal(unreadablePanel.elements["prompt-storage-feedback"].textContent, "");
assert.equal(unreadablePanel.elements["retry-prompt-load"].style.display, "none");
assert.ok(unreadablePanel.rows.every(row => row["aria-disabled"] === "true"));
unreadablePanel.buttons["close-prompt-library"]();
await unreadablePanel.buttons["open-prompt-library"]();
await unreadablePanel.rows[1].click();
await unreadablePanel.rows[2].keydown("Enter");
assert.deepEqual(clipboardWrites.splice(0), [expectedPromptBody]);
finishWrite();
await copyDuringReload;
assert.ok(unreadablePanel.rows.every(row => row["aria-disabled"] === "false"));
for (let attempt = 0; attempt < 3; attempt++) {
  unreadablePanel.buttons["close-prompt-library"]();
  await unreadablePanel.buttons["open-prompt-library"]();
  assert.deepEqual(unreadablePanel.rows.map(row => row.id), repairedLibrary.map(entry => `prompt-${entry.id}`));
  for (const [index, row] of unreadablePanel.rows.entries()) {
    await row.click();
    await row.keydown("Enter");
    await row.keydown(" ");
    await row.keydown("Enter", true);
    await row.keydown("Escape");
    assert.deepEqual(clipboardWrites.splice(0), Array(3).fill(repairedLibrary[index].body));
  }
}

const slowRoot = dataFolder("plugin-data", [dataFolder("custom-prompts", [recordFile(1, sampleA.summary, sampleA.body)])]);
let releaseRead;
const delayedRead = new Promise(resolve => { releaseRead = resolve; });
let readCount = 0;
const getEntries = slowRoot.getEntries.bind(slowRoot);
slowRoot.getEntries = async () => {
  readCount++;
  await delayedRead;
  return getEntries();
};
const slowPanel = loadPanel(promptPresets, navigatorWithClipboard, slowRoot);
const firstLoad = slowPanel.buttons["open-prompt-library"]();
slowPanel.buttons["close-prompt-library"]();
assert.equal(slowPanel.buttons["open-prompt-library"](), firstLoad);
releaseRead();
await firstLoad;
assert.equal(slowPanel.rows.length, 2);
slowPanel.buttons["close-prompt-library"]();
await slowPanel.buttons["open-prompt-library"]();
assert.equal(readCount, 1);

// 阶段二：在没有活动文档时通过表单新增、取消、校验和复制。
const formRoot = dataFolder("plugin-data");
const formPanel = loadPanel(promptPresets, navigatorWithClipboard, formRoot);
const formButtons = formPanel.buttons;
const formElements = formPanel.elements;
const summaryInput = formElements["prompt-summary"];
const bodyInput = formElements["prompt-body"];
const summaryError = formElements["prompt-summary-error"];
const bodyError = formElements["prompt-body-error"];
await formButtons["open-prompt-library"]();
assert.equal(formElements["add-prompt"].disabled, false);
assert.deepEqual(formRoot.entries, []);
const accessesBeforeSave = clipboardAccesses;
formButtons["add-prompt"]();
assert.equal(formElements["main-view"].style.display, "none");
assert.equal(formElements["prompt-library-view"].style.display, "none");
assert.equal(formElements["prompt-form-view"].style.display, "flex");
assert.equal(formPanel.focusedId, "prompt-summary");
assert.equal(summaryInput.value, "");
assert.equal(bodyInput.value, "");

summaryInput.enter("   ");
bodyInput.enter("\n \t");
await formButtons["save-prompt"]();
assert.equal(summaryError.textContent, "请输入摘要");
assert.equal(bodyError.textContent, "");
assert.equal(formPanel.focusedId, "prompt-summary");
assert.equal(summaryInput.value, "   ");
assert.equal(bodyInput.value, "\n \t");
summaryInput.enter("第一行\n第二行");
await formButtons["save-prompt"]();
assert.equal(summaryError.textContent, "摘要必须为单行文本");
assert.equal(formPanel.focusedId, "prompt-summary");
assert.equal(summaryInput.value, "第一行\n第二行");
assert.equal(bodyInput.value, "\n \t");
summaryInput.enter(` ${sampleA.summary} `);
assert.equal(summaryError.textContent, "");
await formButtons["save-prompt"]();
assert.equal(bodyError.textContent, "请输入提示词正文");
assert.equal(formPanel.focusedId, "prompt-body");
assert.deepEqual(formRoot.entries, []);

bodyInput.enter(sampleA.body);
const savingA = formButtons["save-prompt"]();
assert.equal(formElements["prompt-form-feedback"].textContent, "正在保存提示词…");
assert.ok([summaryInput, bodyInput, formElements["save-prompt"], formElements["cancel-prompt"]].every(control => control.disabled));
await savingA;
flushTimers();
assert.equal(formElements["prompt-form-view"].style.display, "none");
assert.equal(formElements["prompt-library-view"].style.display, "flex");
assert.equal(formElements["prompt-saved-feedback"].textContent, "已保存提示词");
assert.deepEqual(formPanel.rows.map(row => row.id), [...promptPresets, sampleA].map(entry => `prompt-${entry.id}`));
assert.equal(formPanel.focusedId, `prompt-${sampleA.id}`);
assert.equal(formElements["prompt-list"].scrollTop, formElements["prompt-list"].scrollHeight - formElements["prompt-list"].clientHeight);
assert.equal(summaryInput.value, "");
assert.equal(bodyInput.value, "");

formElements["prompt-list"].scrollTop = 30;
formButtons["add-prompt"]();
summaryInput.enter(` ${sampleA.summary} `);
bodyInput.enter(sampleB.body);
await formButtons["save-prompt"]();
flushTimers();
assert.equal(summaryError.textContent, "已有同名提示词，请更换摘要");
assert.equal(formPanel.focusedId, "prompt-summary");
assert.equal(summaryInput.value, ` ${sampleA.summary} `);
assert.equal(bodyInput.value, sampleB.body);
summaryInput.enter(promptPresets[0].summary);
await formButtons["save-prompt"]();
assert.equal(summaryError.textContent, "已有同名提示词，请更换摘要");
summaryInput.enter("尚未保存的草稿");
formButtons["cancel-prompt"]();
assert.equal(formElements["prompt-form-view"].style.display, "none");
assert.equal(formElements["prompt-list"].scrollTop, 30);
assert.equal(formPanel.rows.length, 2);
formButtons["add-prompt"]();
assert.equal(summaryInput.value, "");
assert.equal(bodyInput.value, "");

summaryInput.enter(sampleB.summary);
bodyInput.enter(sampleB.body);
await formButtons["save-prompt"]();
assert.equal(formElements["prompt-saved-feedback"].textContent, "已保存提示词");
assert.deepEqual(formPanel.rows.map(row => row.textContent), [...promptPresets, sampleA, sampleB].map(entry => entry.summary));
assert.equal(clipboardAccesses, accessesBeforeSave, "进入、校验、保存和取消均不得访问剪贴板");
assert.deepEqual(clipboardWrites, []);
await formPanel.rows[2].click();
await formPanel.rows[0].keydown("Enter");
await formPanel.rows[1].keydown(" ");
assert.deepEqual(clipboardWrites.splice(0), [sampleB.body, expectedPromptBody, sampleA.body]);

formButtons["close-prompt-library"]();
const reopenedFormPanel = loadPanel(promptPresets, navigatorWithClipboard, formRoot);
await reopenedFormPanel.buttons["open-prompt-library"]();
assert.deepEqual(reopenedFormPanel.rows.map(row => row.textContent), [...promptPresets, sampleA, sampleB].map(entry => entry.summary));
await reopenedFormPanel.rows[1].click();
await reopenedFormPanel.rows[2].click();
assert.deepEqual(clipboardWrites.splice(0), [sampleA.body, sampleB.body]);
reopenedFormPanel.buttons["close-prompt-library"]();
await reopenedFormPanel.buttons["open-prompt-library"]();
assert.equal(reopenedFormPanel.rows.length, 3);

const dozen = Array.from({ length: 12 }, (_, index) => record(index + 1, `记录 ${index + 1}`, sampleB.body));
const longRoot = dataFolder("plugin-data", [dataFolder("custom-prompts",
  dozen.slice().reverse().map((entry, index) => recordFile(12 - index, entry.summary, entry.body)))]);
const longPanel = loadPanel(promptPresets, navigatorWithClipboard, longRoot);
await longPanel.buttons["open-prompt-library"]();
assert.deepEqual(longPanel.rows.map(row => row.textContent), [...promptPresets, ...dozen].map(entry => entry.summary));
const longSummary = "<保留原始纹理>".repeat(12);
const longBody = `  ${sampleA.body.repeat(20)}\n  ${sampleB.body}\n `;
longPanel.buttons["add-prompt"]();
longPanel.elements["prompt-summary"].enter(longSummary);
longPanel.elements["prompt-body"].enter(longBody);
await longPanel.buttons["save-prompt"]();
flushTimers();
assert.equal(longPanel.rows.length, 14);
assert.equal(longPanel.rows[13].textContent, longSummary);
assert.equal(longPanel.focusedId, "prompt-custom-13");
assert.equal(longPanel.elements["prompt-list"].scrollTop, longPanel.elements["prompt-list"].scrollHeight - longPanel.elements["prompt-list"].clientHeight);
await longPanel.rows[13].click();
assert.deepEqual(clipboardWrites.splice(0), [longBody]);
longPanel.buttons["close-prompt-library"]();
assert.equal(longPanel.elements["main-view"].style.display, "flex");

// C6：通过真实表单事件验证延迟、确定失败和发布结果不明确后的恢复。
const recoverySummary = ` ${sampleB.summary} `;
async function openRecoveryForm(fixture) {
  const panel = loadPanel(promptPresets, navigatorWithClipboard, fixture.root);
  await panel.buttons["open-prompt-library"]();
  panel.buttons["add-prompt"]();
  panel.elements["prompt-summary"].enter(recoverySummary);
  panel.elements["prompt-body"].enter(sampleB.body);
  return panel;
}

function assertRetainedDraft(panel, message) {
  const { elements } = panel;
  assert.equal(elements["prompt-form-view"].style.display, "flex");
  assert.equal(elements["prompt-summary"].value, recoverySummary);
  assert.equal(elements["prompt-body"].value, sampleB.body);
  assert.equal(elements["prompt-form-feedback"].textContent, message);
  assert.ok(["prompt-summary", "prompt-body", "save-prompt", "cancel-prompt"].every(id => !elements[id].disabled));
}

async function assertRecoveryPanelSaved(panel, fixture) {
  flushTimers();
  assert.equal(panel.elements["prompt-form-view"].style.display, "none");
  assert.equal(panel.elements["prompt-library-view"].style.display, "flex");
  assert.equal(panel.elements["prompt-saved-feedback"].textContent, "已保存提示词");
  assert.equal(panel.elements["prompt-summary"].value, "");
  assert.equal(panel.elements["prompt-body"].value, "");
  assert.equal(panel.focusedId, "prompt-custom-2");
  await assertRecovered(fixture);
  assert.deepEqual(panel.rows.map(row => row.id), [...promptPresets, sampleA, sampleB].map(entry => `prompt-${entry.id}`));
  const reloaded = loadPanel(promptPresets, navigatorWithClipboard, fixture.root);
  await reloaded.buttons["open-prompt-library"]();
  assert.deepEqual(reloaded.rows.map(row => row.id), panel.rows.map(row => row.id));
  await reloaded.rows[1].click();
  await reloaded.rows[2].keydown("Enter");
  assert.deepEqual(clipboardWrites.splice(0), [sampleA.body, sampleB.body]);
}

{
  const fixture = promptRecoveryFixture();
  const panel = await openRecoveryForm(fixture);
  const { directory } = fixture;
  const previousClipboardAccesses = clipboardAccesses;
  let writes = 0;
  let startWrite;
  let releaseWrite;
  const writeStarted = new Promise(resolve => { startWrite = resolve; });
  const writeDelay = new Promise(resolve => { releaseWrite = resolve; });
  directory.beforeWrite = async file => {
    writes++;
    startWrite();
    await writeDelay;
    file.content = "{partial";
    throw new Error("写入中断");
  };
  const firstSave = panel.buttons["save-prompt"]();
  await writeStarted;
  const duplicates = [panel.buttons["save-prompt"](), panel.buttons["save-prompt"]()];
  await panel.buttons["cancel-prompt"]();
  assert.equal(panel.elements["prompt-form-view"].style.display, "flex");
  assert.equal(panel.elements["prompt-form-feedback"].textContent, "正在保存提示词…");
  assert.ok(["prompt-summary", "prompt-body", "save-prompt", "cancel-prompt"].every(id => panel.elements[id].disabled));
  assert.equal(writes, 1);
  assert.equal(directory.entries.length, 2);
  releaseWrite();
  await Promise.all([firstSave, ...duplicates]);
  assert.equal(writes, 1);
  assertRetainedDraft(panel, "保存失败，请重试");
  assert.deepEqual(await fixture.store.load(), { entries: [sampleA], skippedCount: 0 });
  assert.deepEqual(directory.entries, [fixture.original]);

  // 再次尝试时模拟成功的慢写入，同样只允许一次发布。
  const retryStarted = new Promise(resolve => { startWrite = resolve; });
  const retryDelay = new Promise(resolve => { releaseWrite = resolve; });
  let publications = 0;
  directory.beforeWrite = async () => { writes++; startWrite(); await retryDelay; };
  directory.beforeMove = () => { publications++; };
  const retrySave = panel.buttons["save-prompt"]();
  await retryStarted;
  const duplicateRetry = panel.buttons["save-prompt"]();
  releaseWrite();
  await Promise.all([retrySave, duplicateRetry]);
  assert.equal(writes, 2);
  assert.equal(publications, 1);
  assert.equal(clipboardAccesses, previousClipboardAccesses);
  await assertRecoveryPanelSaved(panel, fixture);
}

{
  const fixture = promptRecoveryFixture();
  const panel = await openRecoveryForm(fixture);
  fixture.directory.beforeMove = () => { throw new Error("发布前中断"); };
  await panel.buttons["save-prompt"]();
  assertRetainedDraft(panel, "保存失败，请重试");
  await panel.buttons["cancel-prompt"]();
  assert.equal(panel.elements["prompt-library-view"].style.display, "flex");
  assert.deepEqual(panel.rows.map(row => row.id), [...promptPresets, sampleA].map(entry => `prompt-${entry.id}`));
  await panel.rows[1].click();
  assert.deepEqual(clipboardWrites.splice(0), [sampleA.body]);
  panel.buttons["add-prompt"]();
  assert.equal(panel.elements["prompt-summary"].value, "");
  assert.equal(panel.elements["prompt-body"].value, "");
  panel.elements["prompt-summary"].enter(recoverySummary);
  panel.elements["prompt-body"].enter(sampleB.body);
  delete fixture.directory.beforeMove;
  await panel.buttons["save-prompt"]();
  await assertRecoveryPanelSaved(panel, fixture);
}

for (const unavailable of ["directory", "target"]) {
  const fixture = promptRecoveryFixture();
  const panel = await openRecoveryForm(fixture);
  const { directory } = fixture;
  const previousClipboardAccesses = clipboardAccesses;
  directory.afterMove = file => {
    (unavailable === "directory" ? directory : file).failRead = true;
    throw new Error("已发布但没有成功响应");
  };
  await panel.buttons["save-prompt"]();
  assertRetainedDraft(panel, "无法确认保存结果，请重试");
  const published = directory.entries[1];
  delete directory.afterMove;
  await panel.buttons["save-prompt"]();
  assertRetainedDraft(panel, "无法确认保存结果，请重试");
  assert.deepEqual(directory.entries, [fixture.original, published]);
  directory.failRead = false;
  published.failRead = false;
  await panel.buttons["save-prompt"]();
  assert.equal(directory.entries[1], published);
  assert.equal(clipboardAccesses, previousClipboardAccesses);
  await assertRecoveryPanelSaved(panel, fixture);
}

{
  const fixture = promptRecoveryFixture();
  const panel = await openRecoveryForm(fixture);
  fixture.directory.beforeMove = () => {
    fixture.directory.failRead = true;
    throw new Error("发布前中断，暂时无法读取目录");
  };
  await panel.buttons["save-prompt"]();
  assertRetainedDraft(panel, "无法确认保存结果，请重试");
  assert.equal(fixture.directory.entries.length, 2);
  assert.ok(fixture.directory.entries[1].name.startsWith(".pending-"));
  fixture.directory.failRead = false;
  delete fixture.directory.beforeMove;
  await panel.buttons["save-prompt"]();
  await assertRecoveryPanelSaved(panel, fixture);
}

{
  const fixture = promptRecoveryFixture();
  const panel = await openRecoveryForm(fixture);
  fixture.directory.afterMove = file => {
    file.failRead = true;
    throw new Error("已发布但没有成功响应");
  };
  await panel.buttons["save-prompt"]();
  assertRetainedDraft(panel, "无法确认保存结果，请重试");
  await panel.buttons["cancel-prompt"]();
  assert.deepEqual(panel.rows.map(row => row.id), [...promptPresets, sampleA].map(entry => `prompt-${entry.id}`));
  assert.equal(panel.elements["prompt-storage-feedback"].textContent, "1 条自定义提示词未加载");
  await panel.rows[1].click();
  assert.deepEqual(clipboardWrites.splice(0), [sampleA.body]);
  fixture.directory.entries[1].failRead = false;
  await panel.buttons["retry-prompt-load"]();
  assert.deepEqual(panel.rows.map(row => row.id), [...promptPresets, sampleA, sampleB].map(entry => `prompt-${entry.id}`));
  panel.buttons["add-prompt"]();
  panel.elements["prompt-summary"].enter(sampleB.summary);
  panel.elements["prompt-body"].enter(sampleB.body);
  await panel.buttons["save-prompt"]();
  assert.equal(panel.elements["prompt-summary-error"].textContent, "已有同名提示词，请更换摘要");
  await panel.buttons["cancel-prompt"]();
  await panel.rows[2].click();
  assert.deepEqual(clipboardWrites.splice(0), [sampleB.body]);
  await assertRecovered(fixture);
}

{
  const fixture = promptRecoveryFixture();
  const panel = await openRecoveryForm(fixture);
  fixture.directory.afterMove = file => {
    file.failRead = true;
    throw new Error("已发布但没有成功响应");
  };
  await panel.buttons["save-prompt"]();
  assertRetainedDraft(panel, "无法确认保存结果，请重试");
  fixture.directory.entries[1].failRead = false;
  delete fixture.directory.afterMove;
  panel.elements["prompt-body"].enter("修改后的正文");
  await panel.buttons["save-prompt"]();
  assert.equal(panel.elements["prompt-summary-error"].textContent, "已有同名提示词，请更换摘要");
  assert.equal(panel.elements["prompt-body"].value, "修改后的正文");
  const sampleC = record(3, "第三套提示词", "修改后的正文");
  panel.elements["prompt-summary"].enter(sampleC.summary);
  await panel.buttons["save-prompt"]();
  flushTimers();
  assert.deepEqual(panel.rows.map(row => row.id), [...promptPresets, sampleA, sampleB, sampleC].map(entry => `prompt-${entry.id}`));
  assert.equal(panel.focusedId, "prompt-custom-3");
  assert.deepEqual(await fixture.store.load(), { entries: [sampleA, sampleB, sampleC], skippedCount: 0 });
  await panel.rows[2].click();
  await panel.rows[3].click();
  assert.deepEqual(clipboardWrites.splice(0), [sampleB.body, sampleC.body]);
}

const { buttons, elements, rows, showPanel } = loadPanel(promptPresets, navigatorWithClipboard);
const { status, feedback } = elements;
const openPromptLibrary = buttons["open-prompt-library"];
const closePromptLibrary = buttons["close-prompt-library"];
const inspect = buttons.inspect;
const create = buttons["create-group"];
const check = buttons["check-frame"];
const cancel = buttons["cancel-adjustment"];
const exportGroup = buttons["export-group"];
const expand = buttons["expand-frame"];
const preview = buttons["preview-rectangle"];
const apply = buttons["apply-rectangle"];
const cancelRepair = buttons["cancel-repair"];
showPanel();
assert.match(status.textContent, /请先打开/);
await openPromptLibrary();
assert.equal(elements["main-view"].style.display, "none");
assert.equal(elements["prompt-library-view"].style.display, "flex");
assert.deepEqual(rows.map(row => row.textContent), [promptPresets[0].summary]);
assert.equal(rows[0].role, "button");
assert.equal(rows[0].tabindex, "0");
closePromptLibrary();
assert.deepEqual(clipboardWrites, []);
assert.equal(elements["main-view"].style.display, "flex");
assert.equal(elements["prompt-library-view"].style.display, "none");
openPromptLibrary();
for (let attempt = 0; attempt < 2; attempt++) {
  await rows[0].click();
  assert.equal(elements["prompt-feedback"].textContent, "已复制提示词");
  assert.deepEqual(clipboardWrites.splice(0), [expectedPromptBody]);
}
closePromptLibrary();
assert.equal(elements["main-view"].style.display, "flex");
assert.equal(elements["prompt-library-view"].style.display, "none");
assert.match(status.textContent, /请先打开/);
assert.equal(folderPicks, 0);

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
assert.equal(status.textContent, "广色域.psd\n画布 4200 × 3200 px\n最近一次读数 · 当前没有活动选区");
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
  [{ ...valid, left: 440.5 }, true, /非整数像素/],
]) {
  Object.assign(doc.selection, { bounds, solid });
  await check();
  assert.match(feedback.textContent, expected);
  const reason = feedback.textContent;
  await exportGroup();
  assert.equal(feedback.textContent, reason);
  assert.equal(app.documents.length, 2);
  assert.equal(entries.length, 2);
  assert.equal(doc.selection.bounds, bounds);
  assert.equal(doc.selection.solid, solid);
}

Object.assign(doc.selection, { bounds: target, solid: true });
await check();
assert.match(feedback.textContent, /取景框有效 · 800 × 600 px/);
assert.equal(doc.selection.bounds, target);
assert.equal(doc.selection.solid, true);

const actualChannel = doc.channels[0];
for (const [side, label, delta] of [
  ["left", "左", 1], ["top", "上", 1], ["right", "右", -1], ["bottom", "下", -1]
]) {
  const clipped = { ...valid, [side]: target[side] + delta };
  doc.selection.bounds = clipped;
  await check();
  assert.equal(feedback.textContent, `${label}边截掉目标 1 px，请向${label}扩展至少 1 px。`);
  const reason = feedback.textContent;
  await exportGroup();
  assert.equal(feedback.textContent, reason);
  assert.equal(doc.selection.bounds, clipped);
  await expand();
  assert.match(feedback.textContent, /已扩展至完整目标/);
  const expanded = { ...valid, [side]: target[side] };
  assert.deepEqual({ ...doc.selection.bounds }, expanded);
  assert.equal(doc.selection.solid, true);
  assert.equal(doc.channels[0], actualChannel);
}

const clippedCorner = { ...valid, left: 1001, top: 902 };
doc.selection.bounds = clippedCorner;
await check();
assert.equal(feedback.textContent,
  "左边截掉目标 1 px，请向左扩展至少 1 px。\n上边截掉目标 2 px，请向上扩展至少 2 px。");

Object.assign(doc.selection, { bounds: valid, solid: false });
const beforePreview = [historySuspensions, channelLoads];
await preview();
assert.deepEqual([historySuspensions, channelLoads], beforePreview);
assert.equal(elements["repair-preview"].style.display, "flex");
assert.match(elements["preview-bounds"].textContent, /1840 × 1260 px\n左 440、上 540、右 2280、下 1800 px/);
assert.equal(doc.selection.bounds, valid);
assert.equal(doc.selection.solid, false);
const mainViewReadouts = [status.textContent, feedback.textContent, elements["preview-bounds"].textContent];
openPromptLibrary();
closePromptLibrary();
assert.deepEqual([status.textContent, feedback.textContent, elements["preview-bounds"].textContent], mainViewReadouts);
assert.equal(elements["repair-preview"].style.display, "flex");
assert.equal(elements["apply-rectangle"].disabled, false);
assert.equal(doc.selection.bounds, valid);
assert.deepEqual([historySuspensions, channelLoads], beforePreview);
await cancelRepair();
assert.equal(elements["repair-preview"].style.display, "none");
assert.equal(elements["apply-rectangle"].disabled, true);
assert.equal(doc.selection.bounds, valid);
assert.equal(doc.selection.solid, false);
assert.deepEqual([historySuspensions, channelLoads], beforePreview);

await preview();
const adjusted = { ...valid, right: 2281 };
doc.selection.bounds = adjusted;
const previewMessage = feedback.textContent;
for (const event of ["set", "transform"]) {
  assert.ok(subscribedEvents.includes(event));
  onDocumentEvent(event);
}
assert.equal(timers.size, 1);
const [timer, refresh] = timers.entries().next().value;
timers.delete(timer);
refresh();
assert.equal(timers.size, 0);
assert.match(status.textContent, /最近一次读数.*1841 × 1260 px\n左 440、上 540、右 2281、下 1800 px/);
assert.equal(feedback.textContent, previewMessage);
assert.equal(elements["apply-rectangle"].disabled, true);
assert.deepEqual([historySuspensions, channelLoads], beforePreview);
await apply();
assert.match(feedback.textContent, /预览已失效/);
assert.equal(doc.selection.bounds, adjusted);

doc.selection.bounds = { ...valid, right: doc.width + 1 };
await preview();
assert.match(feedback.textContent, /位于画布内/);
assert.equal(elements["apply-rectangle"].disabled, true);

doc.selection.bounds = valid;
await preview();
doc.width++;
await apply();
assert.match(feedback.textContent, /预览已失效/);
assert.equal(doc.selection.bounds, valid);
assert.equal(doc.selection.solid, false);
doc.width--;
await preview();
await apply();
assert.match(feedback.textContent, /已应用外接矩形 · 1840 × 1260 px\n取景框已通过校验/);
assert.deepEqual({ ...doc.selection.bounds }, valid);
assert.equal(doc.selection.solid, true);

doc.selection.solid = false;
doc.selection.bounds = clippedCorner;
await preview();
doc.failRectangle = true;
await apply();
assert.match(feedback.textContent, /设置矩形失败/);
assert.equal(doc.selection.bounds, clippedCorner);
assert.equal(doc.selection.solid, false);
doc.failRectangle = false;
await preview();
await apply();
assert.match(feedback.textContent, /已应用外接矩形.*\n左边截掉目标 1 px.*\n上边截掉目标 2 px/);
assert.deepEqual({ ...doc.selection.bounds }, clippedCorner);
assert.equal(doc.selection.solid, true);
assert.equal(elements["apply-rectangle"].disabled, true);
await expand();
assert.deepEqual({ ...doc.selection.bounds }, { ...valid, left: target.left, top: target.top });
assert.equal(doc.channels[0], actualChannel);
assert.equal(actualChannel.bounds, target);
assert.equal(actualChannel.solid, false);

doc.selection.bounds = valid;
await check();
assert.match(feedback.textContent, /取景框有效 · 1840 × 1260 px/);
doc.channels[0] = { ...actualChannel, id: nextChannelId++ };
await check();
assert.match(feedback.textContent, /找不到本组/);
doc.channels[0] = actualChannel;
actualChannel.bounds = { ...target, right: 1799 };
await check();
assert.match(feedback.textContent, /目标范围已变化/);
assert.equal(doc.selection.bounds, valid);
actualChannel.bounds = target;
doc.failLoad = true;
await check();
assert.match(feedback.textContent, /载入 AI_MASK5 通道失败：宿主无法载入通道/);
assert.equal(doc.selection.bounds, valid);
doc.failLoad = false;

app.activeDocument = secondDoc;
onDocumentEvent("select");
assert.doesNotMatch(status.textContent, /AI_MASK5/);
await cancel();
assert.equal(secondDoc.channels.length, 0);
assert.equal(secondDoc.selection.bounds, null);
app.activeDocument = doc;
onDocumentEvent("select");
assert.match(status.textContent, /第 5 组/);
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

let copyId = 10;
doc.bitsPerChannel = 16;
doc.colorProfileName = "Adobe RGB (1998)";
async function duplicate(name, mergeLayersOnly) {
  const doc = this;
  assert.equal(modal, true);
  assert.equal(mergeLayersOnly, true);
  if (doc.failDuplicate) throw new Error("宿主无法复制");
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
const shortFrame = { ...finalFrame, left: 1 };
doc.selection.bounds = shortFrame;
await exportGroup();
assert.equal(feedback.textContent, "左边截掉目标 1 px，请向左扩展至少 1 px。");
assert.equal(doc.selection.bounds, shortFrame);
assert.equal(entries.length, 2);
assert.equal(app.documents.length, 2);
await expand();
assert.deepEqual({ ...doc.selection.bounds }, finalFrame);

doc.failDuplicate = true;
await exportGroup();
assert.match(feedback.textContent, /复制副本失败\n宿主无法复制/);
assert.equal(entries.length, 2);
assert.equal(app.documents.length, 2);
doc.failDuplicate = false;

doc.selection.bounds = Object.create(finalFrame);
folder.failReference = true;
await exportGroup();
assert.match(feedback.textContent, /保存参考图失败\n参考图保存失败/);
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
assert.match(status.textContent, /素材目录：冲突测试目录/);
const retainedFrame = photo.selection.bounds;
await changeFolder();
assert.match(status.textContent, /素材目录：重试目录/);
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
const secondMask = original.channels[1];
const adjustedFrame = { left: 0, top: 0, right: 1100, bottom: 825 };
original.selection.bounds = adjustedFrame;
const folderPicksBeforeCopy = folderPicks;
const hostReadsBeforeCopy = [historySuspensions, channelLoads];
await openPromptLibrary();
await rows[0].click();
assert.equal(elements["prompt-feedback"].textContent, "已复制提示词");
assert.deepEqual(clipboardWrites.splice(0), [expectedPromptBody]);
buttons["add-prompt"]();
elements["prompt-summary"].enter(sampleA.summary);
elements["prompt-body"].enter(sampleA.body);
await buttons["save-prompt"]();
assert.equal(elements["prompt-saved-feedback"].textContent, "已保存提示词");
assert.deepEqual(rows.map(row => row.textContent), [promptPresets[0].summary, sampleA.summary]);
assert.deepEqual(clipboardWrites, []);
await rows[1].click();
assert.equal(elements["prompt-feedback"].textContent, "已复制提示词");
assert.deepEqual(clipboardWrites.splice(0), [sampleA.body]);
closePromptLibrary();
assert.equal(app.activeDocument, original);
assert.equal(original.selection.bounds, adjustedFrame);
assert.equal(original.selection.solid, true);
assert.equal(original.channels[1], secondMask);
assert.equal(secondMask.bounds, edge);
assert.deepEqual([historySuspensions, channelLoads], hostReadsBeforeCopy);
await check();
assert.match(feedback.textContent, /取景框有效 · 1100 × 825 px/);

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
assert.deepEqual([secondCopy.width, secondCopy.height], [1100, 825]);
assert.equal(empty.entries[2].markerOpacity, undefined);
assert.equal(empty.entries[3].markerOpacity, 35);
assert.equal(folderPicks, folderPicksBeforeCopy);
assert.equal(folderChoices.length, 0);

console.log("通过：提示词库导航、纯文本复制、条目绑定、失败重试及连续点击（模拟宿主）");
console.log("通过：自定义提示词按序保存与读回、正式文件冲突保护、异常记录隔离及分组重绘（模拟宿主）");
console.log("通过：新增表单、校验、取消、保存后定位、逐项复制与重载读取（模拟宿主）");
console.log("通过：C6、C7 写入与发布异常恢复、原目标核对、重复提交保护、异常读取重试及重绘后的单次复制（模拟宿主）");
console.log("通过：C9 调整取景后新增并复制提示词，返回并沿用原通道、选区、组号和目录导出（模拟宿主）");
console.log("通过：面板接线、取景校验与修正、通知刷新、多组导出、同名保护、失败回滚及重试（模拟宿主）");
