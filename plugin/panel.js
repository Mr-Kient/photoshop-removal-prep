const { action, app, constants, core } = require("photoshop");
const { entrypoints, storage } = require("uxp");
const promptPresets = require("./prompt-presets.js");
const { createCustomPromptStore, validatePromptDraft } = require("./custom-prompt-store.js");

const sessions = new Map();
const sides = ["left", "top", "right", "bottom"];
const inspectButton = document.getElementById("inspect");
const createButton = document.getElementById("create-group");
const checkButton = document.getElementById("check-frame");
const exportButton = document.getElementById("export-group");
const expandButton = document.getElementById("expand-frame");
const previewButton = document.getElementById("preview-rectangle");
const applyButton = document.getElementById("apply-rectangle");
const cancelRepairButton = document.getElementById("cancel-repair");
const folderButton = document.getElementById("change-folder");
const cancelButton = document.getElementById("cancel-adjustment");
const status = document.getElementById("status");
const feedback = document.getElementById("feedback");
const repairPreview = document.getElementById("repair-preview");
const previewBounds = document.getElementById("preview-bounds");
const mainView = document.getElementById("main-view");
const promptLibraryView = document.getElementById("prompt-library-view");
let busy = false;
let displayedDocumentId;
let refreshTimer;

function activeDocument() {
  return app.documents.length ? app.activeDocument : null;
}

function sizeText(bounds) {
  return `${bounds.right - bounds.left} × ${bounds.bottom - bounds.top} px`;
}

function boundsText({ left, top, right, bottom }) {
  return `左 ${left}、上 ${top}、右 ${right}、下 ${bottom} px`;
}

function errorMessage(error) {
  // Photoshop 也会以字符串拒绝模态操作。
  return error?.message || String(error).replace(/^Error:\s*/, "");
}

function refreshPanel(message) {
  let doc;
  let session;
  try {
    const openIds = new Set();
    app.documents.forEach(openDoc => openIds.add(openDoc.id));
    for (const id of sessions.keys()) {
      if (!openIds.has(id)) sessions.delete(id);
    }

    doc = activeDocument();
    session = sessions.get(doc?.id);
    if (doc) {
      const frame = readFrameBounds(doc);
      const selection = frame
        ? `最近一次读数 · 选区外接矩形 ${sizeText(frame)}\n${boundsText(frame)}`
        : "最近一次读数 · 当前没有活动选区";
      const group = session?.group;
      const groupInfo = group
        ? `\n第 ${group.number} 组 · ${group.channelName}\n素材目录：${session.folder.name}\n目标 ${boundsText(group.target)}`
        : "";
      status.textContent = `${doc.title}\n画布 ${doc.width} × ${doc.height} px\n${selection}${groupInfo}`;
      if (session?.framePreview && (!sameBounds(frame, session.framePreview.frame) ||
          doc.width !== group.canvas.right || doc.height !== group.canvas.bottom)) {
        delete session.framePreview;
      }
    } else {
      status.textContent = "请先打开一个 Photoshop 文档。";
    }
  } catch (error) {
    status.textContent = `读取文档失败：${errorMessage(error)}`;
  }

  const group = session?.group;
  if (message !== undefined || doc?.id !== displayedDocumentId) feedback.textContent = message || "";
  displayedDocumentId = doc?.id;
  const preview = session?.framePreview;
  repairPreview.style.display = preview ? "flex" : "none";
  previewBounds.textContent = preview
    ? `将采用的外接矩形 · ${sizeText(preview.rectangle)}\n${boundsText(preview.rectangle)}`
    : "";
  inspectButton.disabled = busy;
  createButton.disabled = busy || Boolean(group);
  checkButton.disabled = busy || !group;
  exportButton.disabled = busy || !group;
  expandButton.disabled = busy || !group;
  previewButton.disabled = busy || !group;
  applyButton.disabled = busy || !preview;
  cancelRepairButton.disabled = busy || !preview;
  folderButton.disabled = busy || !group;
  cancelButton.disabled = busy || !group;
}

function sameBounds(a, b) {
  return a && b && sides.every(side => a[side] === b[side]);
}

function contains(outer, inner) {
  return outer.left <= inner.left && outer.top <= inner.top &&
    outer.right >= inner.right && outer.bottom >= inner.bottom;
}

function hasArea(bounds) {
  return bounds && sides.every(side => Number.isFinite(bounds[side])) &&
    bounds.right > bounds.left && bounds.bottom > bounds.top;
}

function readFrameBounds(doc) {
  const bounds = doc.selection.bounds;
  if (!hasArea(bounds)) return null;
  const { left, top, right, bottom } = bounds;
  return { left, top, right, bottom };
}

function clipToCanvas(bounds, { right, bottom }) {
  return {
    left: Math.max(0, Math.floor(bounds.left)),
    top: Math.max(0, Math.floor(bounds.top)),
    right: Math.min(right, Math.ceil(bounds.right)),
    bottom: Math.min(bottom, Math.ceil(bounds.bottom))
  };
}

function targetBounds(selection, canvas) {
  const bounds = selection.bounds;
  return hasArea(bounds) ? clipToCanvas(bounds, canvas) : null;
}

function suggestedFrame(target, canvas) {
  const marginX = (target.right - target.left) / 2;
  const marginY = (target.bottom - target.top) / 2;
  return clipToCanvas({
    left: target.left - marginX,
    top: target.top - marginY,
    right: target.right + marginX,
    bottom: target.bottom + marginY
  }, canvas);
}

function nextGroupNumber(doc, entries) {
  let largest = 0n;
  function count(match) {
    if (!match) return;
    const suffix = BigInt(match[1]);
    if (suffix > largest) largest = suffix;
  }
  doc.channels.forEach(channel => count(/^AI_MASK([0-9]+)$/i.exec(channel.name)));
  entries.forEach(entry => {
    if (entry.isFile) count(/^(?:source|reference)_([0-9]+)\.png$/i.exec(entry.name));
  });
  return String(largest + 1n);
}

function requireActive(doc) {
  if (activeDocument()?.id !== doc.id) {
    throw new Error("请切回这组所属的原文档，再继续操作。");
  }
}

async function readChannel(doc, reference) {
  // Channel DOM 不公开稳定 ID。动作描述符的 ID 可用于识别重命名或重建的通道。
  const [descriptor] = await action.batchPlay([{
    _obj: "get",
    _target: [{ _ref: "channel", ...reference }, { _ref: "document", _id: doc.id }]
  }], {});
  return descriptor?.alphaChannelOptions && Number.isInteger(descriptor.ID) ? descriptor : null;
}

async function findGroupChannel(doc, group) {
  const descriptor = await readChannel(doc, { _id: group.channelId });
  if (descriptor?.ID !== group.channelId) return null;
  const channel = doc.channels[descriptor.itemIndex - 1];
  return channel?.name === descriptor.channelName ? channel : null;
}

async function createGroup(doc, session) {
  const canvas = { left: 0, top: 0, right: doc.width, bottom: doc.height };
  const target = targetBounds(doc.selection, canvas);
  if (!hasArea(target)) throw new Error("请先在画布上建立要保存的目标选区。");

  const folder = session?.folder || await storage.localFileSystem.getFolder();
  if (!folder) return "已取消选择素材目录。";
  let entries;
  try {
    entries = await folder.getEntries();
  } catch (error) {
    // 目录被移走或访问失效后，允许下次建组重新选择。
    if (session) sessions.delete(doc.id);
    throw new Error(`无法读取素材目录，请重新选择。\n${errorMessage(error)}`);
  }

  const frame = suggestedFrame(target, canvas);
  const commandName = "建立素材组";
  let group;
  await core.executeAsModal(async ({ hostControl }) => {
    requireActive(doc);
    if (doc.width !== canvas.right || doc.height !== canvas.bottom ||
        !sameBounds(targetBounds(doc.selection, canvas), target)) {
      throw new Error("目录选择期间画布或目标选区已变化，请重新建立一组。");
    }

    const number = nextGroupNumber(doc, entries);
    const channelName = `AI_MASK${number}`;
    // 抛出异常时由 Photoshop 回滚尚未提交的历史，恢复原选区和通道列表。
    const history = await hostControl.suspendHistory({ documentID: doc.id, name: commandName });
    await doc.selection.save(channelName);
    const channel = await readChannel(doc, { _name: channelName });
    if (!channel) throw new Error(`无法读取新建通道 ${channelName}。`);
    await doc.selection.selectRectangle(frame, constants.SelectionType.REPLACE, 0);
    if (!sameBounds(doc.selection.bounds, frame) || !doc.selection.solid) {
      throw new Error("无法在画布上建立建议取景框。");
    }
    await hostControl.resumeHistory(history, true);
    group = { number, channelName, channelId: channel.ID, canvas, target };
  }, { commandName });

  sessions.set(doc.id, { folder, group });
  return `建议取景 ${sizeText(frame)}\n平移或沿轴缩放取景框后按回车提交。也可重画无羽化的矩形。`;
}

function inspectFrameGeometry(doc, group) {
  requireActive(doc);
  const { canvas, target } = group;
  const frame = readFrameBounds(doc);
  const result = { frame, target };
  const invalid = (issue, message) => ({ ...result, issue, message });
  if (doc.width !== canvas.right || doc.height !== canvas.bottom) {
    return invalid("canvasChanged", "画布尺寸已变化，请结束调整后重新建组。");
  }

  if (!frame) return invalid("empty", "当前没有取景框，请在画布上重画矩形选区。");
  if (!contains(canvas, frame)) {
    return invalid("outsideCanvas", "取景框须位于画布内，请移回画布或重画。");
  }
  if (!doc.selection.solid) {
    return invalid("nonSolid", "取景框形状无效，可能有旋转、羽化或空洞。请重画无羽化矩形，或按外接矩形取景。");
  }
  if (!sides.every(side => Number.isInteger(frame[side]))) {
    return invalid("fractional", "取景框边界含非整数像素，请重画落在整数像素上的矩形。");
  }
  if (!contains(frame, target)) {
    const gaps = [
      ["左", frame.left - target.left],
      ["上", frame.top - target.top],
      ["右", target.right - frame.right],
      ["下", target.bottom - frame.bottom]
    ];
    const message = gaps.filter(([, pixels]) => pixels > 0)
      .map(([side, pixels]) => `${side}边截掉目标 ${pixels} px，请向${side}扩展至少 ${pixels} px。`)
      .join("\n");
    return invalid("targetClipped", message);
  }
  return result;
}

async function targetChannelIssue(doc, group, hostControl) {
  let channel;
  try {
    channel = await findGroupChannel(doc, group);
  } catch (error) {
    return `读取 ${group.channelName} 通道失败：${errorMessage(error)}`;
  }
  if (channel?.name !== group.channelName) {
    return `找不到本组的 ${group.channelName} 通道，请结束调整后重新建组。`;
  }

  // 暂时载入通道读边界，回滚选区变更以保留用户刚确认的矩形。
  const history = await hostControl.suspendHistory({ documentID: doc.id, name: "校验取景框" });
  let savedTarget;
  try {
    await doc.selection.load(channel, constants.SelectionType.REPLACE);
    savedTarget = targetBounds(doc.selection, group.canvas);
  } catch (error) {
    return `载入 ${group.channelName} 通道失败：${errorMessage(error)}`;
  } finally {
    await hostControl.resumeHistory(history, false);
  }
  if (!sameBounds(savedTarget, group.target)) {
    return `${group.channelName} 的目标范围已变化，请结束调整后重新建组。`;
  }
}

async function validateFrame(doc, group, hostControl) {
  const result = inspectFrameGeometry(doc, group);
  if (result.issue) return result;
  const message = await targetChannelIssue(doc, group, hostControl);
  return message ? { ...result, issue: "channel", message } : result;
}

async function checkFrame(doc, { group }) {
  let result;
  await core.executeAsModal(async ({ hostControl }) => {
    result = await validateFrame(doc, group, hostControl);
  }, { commandName: "校验取景框" });
  return result.message || `取景框有效 · ${sizeText(result.frame)}\n校验时 ${boundsText(result.frame)}`;
}

function previewRectangle(doc, session) {
  const { group } = session;
  const { frame, issue, message } = inspectFrameGeometry(doc, group);
  delete session.framePreview;
  if (issue !== "nonSolid") return message || "当前取景框已是实心矩形。";
  session.framePreview = { frame, rectangle: clipToCanvas(frame, group.canvas) };
}

function cancelRepair(_doc, session) {
  delete session.framePreview;
  return "已取消修正。";
}

async function repairFrame(doc, session, usePreview) {
  const { group, framePreview } = session;
  const commandName = usePreview ? "应用外接矩形" : "扩展至完整目标";
  let message;
  await core.executeAsModal(async context => {
    const { hostControl } = context;
    const result = inspectFrameGeometry(doc, group);
    const { frame, target, issue } = result;
    let rectangle;
    if (usePreview) {
      delete session.framePreview;
      if (issue !== "nonSolid" || !sameBounds(frame, framePreview?.frame)) {
        message = "取景预览已失效，请重新按外接矩形取景。";
        return;
      }
      rectangle = framePreview.rectangle;
    } else {
      if (issue !== "targetClipped") {
        message = result.message || "当前取景框已完整覆盖目标。";
        return;
      }
      rectangle = {
        left: Math.min(frame.left, target.left),
        top: Math.min(frame.top, target.top),
        right: Math.max(frame.right, target.right),
        bottom: Math.max(frame.bottom, target.bottom)
      };
    }
    message = await targetChannelIssue(doc, group, hostControl);
    if (message) return;

    const history = await hostControl.suspendHistory({ documentID: doc.id, name: commandName });
    await doc.selection.selectRectangle(rectangle, constants.SelectionType.REPLACE, 0);
    const applied = inspectFrameGeometry(doc, group);
    if (!sameBounds(applied.frame, rectangle) || (applied.issue && applied.issue !== "targetClipped")) {
      throw new Error(applied.message || "Photoshop 应用的取景边界与预期不符。");
    }
    if (context.isCancelled) throw new Error("已取消修正。");
    await hostControl.resumeHistory(history, true);
    delete session.framePreview;
    message = [
      `已${commandName} · ${sizeText(applied.frame)}`,
      applied.message || "取景框已通过校验，可以导出。"
    ].join("\n");
  }, { commandName });
  return message;
}

async function addReferenceLayer(copy, channelName) {
  const channel = copy.channels.getByName(channelName);
  const layer = await copy.createPixelLayer({ name: `${channelName} · 红色标记` });
  layer.blendMode = constants.BlendMode.NORMAL;
  await copy.selection.load(channel, constants.SelectionType.REPLACE);
  if (!hasArea(copy.selection.bounds)) throw new Error("裁剪后的目标遮罩为空。");

  // UXP Selection 没有 Fill 接口。直接指定颜色，避免修改 Photoshop 的前景色。
  const [result] = await action.batchPlay([{
    _obj: "fill",
    using: { _enum: "fillContents", _value: "color" },
    color: { _obj: "RGBColor", red: 255, grain: 0, blue: 0 },
    opacity: { _unit: "percentUnit", _value: 100 },
    mode: { _enum: "blendMode", _value: "normal" },
    preserveTransparency: false
  }], {});
  if (result?._obj === "error") throw new Error(result.message || "填充红色标记失败。");

  layer.opacity = 35;
  await copy.selection.deselect();
  return layer;
}

function outputNames({ number }) {
  return [`source_${number}.png`, `reference_${number}.png`];
}

async function requireAvailableNames(folder, names) {
  let occupied;
  try {
    occupied = await folder.getEntries();
  } catch (error) {
    throw new Error(`无法读取素材目录，请更换素材目录。\n${errorMessage(error)}`);
  }
  const conflict = occupied.find(entry => names.includes(entry.name.toLowerCase()));
  if (conflict) throw new Error(`素材目录已有 ${conflict.name}，请更换素材目录或移走同名项目后重试。`);
}

async function changeFolder(doc, session) {
  const folder = await storage.localFileSystem.getFolder();
  if (!folder) return "已取消更换素材目录。";
  await requireAvailableNames(folder, outputNames(session.group));
  requireActive(doc);
  session.folder = folder;
  return "已更换素材目录，可以按当前矩形重试。";
}

async function cleanupExport(folder, files) {
  const leftovers = [];
  for (const { temporaryName, publishedName, metadata } of files) {
    const name = publishedName || temporaryName;
    try {
      const entries = await folder.getEntries();
      const file = entries.find(item => item.isFile && item.name === name);
      if (!file) continue;
      if (publishedName) {
        // 发布后如果同一路径被替换或改写，保留现有文件供用户检查。
        const current = await file.getMetadata();
        if (current.size !== metadata.size ||
            current.dateCreated.getTime() !== metadata.dateCreated.getTime() ||
            current.dateModified.getTime() !== metadata.dateModified.getTime()) {
          leftovers.push(name);
          continue;
        }
      }
      await file.delete();
    } catch (error) {
      leftovers.push(name);
    }
  }
  return leftovers;
}

async function savePngCopy(doc, file) {
  // PNGSaveOptions 没有嵌入 ICC 的选项，由 Photoshop 的保存动作写入配置文件。
  const [result] = await action.batchPlay([{
    _obj: "save",
    as: {
      _obj: "PNGFormat",
      method: { _enum: "PNGMethod", _value: "quick" },
      compression: 6,
      embedIccProfileLastState: { _enum: "embedOff", _value: "embedOn" }
    },
    in: { _path: storage.localFileSystem.createSessionToken(file), _kind: "local" },
    documentID: doc.id,
    copy: true,
    lowerCase: true,
    embedProfiles: true
  }], {});
  if (result?._obj === "error") throw new Error(result.message || "保存 PNG 失败。");
}

async function exportGroup(doc, session) {
  const { folder, group } = session;
  const names = outputNames(group);
  const temporaryPrefix = `.removal-prep-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const files = [];
  async function stagePng(copy, kind) {
    const temporaryName = `${temporaryPrefix}-${kind}.png`;
    const entry = await folder.createFile(temporaryName, { overwrite: false });
    files.push({ entry, temporaryName });
    await savePngCopy(copy, entry);
  }

  let result;
  let stage = "检查素材目录";
  try {
    await requireAvailableNames(folder, names);
    stage = "进入 Photoshop 导出模式";
    await core.executeAsModal(async context => {
      const { hostControl } = context;
      stage = "校验取景框";
      result = await validateFrame(doc, group, hostControl);
      if (result.issue) return;
      const { frame } = result;
      stage = "复制副本";
      const copy = await doc.duplicate(`${doc.title} · 第 ${group.number} 组`, true);
      await hostControl.registerAutoCloseDocument(copy.id);
      stage = "裁剪副本";
      await copy.selection.deselect();
      await copy.crop(frame);
      if (copy.width !== frame.right - frame.left || copy.height !== frame.bottom - frame.top) {
        throw new Error("裁剪副本尺寸与最终取景框不符。");
      }
      stage = "转换副本为 8 位 sRGB";
      const profile = "sRGB IEC61966-2.1";
      if (copy.colorProfileName !== profile) {
        await copy.convertProfile(profile, constants.Intent.RELATIVECOLORIMETRIC, true, true);
      }
      if (copy.bitsPerChannel !== constants.BitsPerChannelType.EIGHT) {
        copy.bitsPerChannel = constants.BitsPerChannelType.EIGHT;
      }
      if (copy.colorProfileName !== profile || copy.bitsPerChannel !== constants.BitsPerChannelType.EIGHT) {
        throw new Error("无法将裁剪副本转换为 8 位 sRGB。");
      }
      copy.activeChannels = copy.componentChannels;

      stage = "保存原图";
      await stagePng(copy, "source");
      stage = "生成参考图标记";
      const marker = await addReferenceLayer(copy, group.channelName);
      stage = "保存参考图";
      await stagePng(copy, "reference");
      stage = "恢复副本的干净画面";
      marker.visible = false;

      for (const [index, file] of files.entries()) {
        const name = names[index];
        stage = `发布 ${name}`;
        file.metadata = await file.entry.getMetadata();
        await requireAvailableNames(folder, [name]);
        if (context.isCancelled) throw new Error("已取消导出。");
        try {
          await file.entry.moveTo(folder, { newName: name, overwrite: false });
        } catch (error) {
          await requireAvailableNames(folder, [name]);
          throw error;
        }
        file.publishedName = name;
      }
      if (context.isCancelled) throw new Error("已取消导出。");
      stage = "保留裁剪副本";
      await hostControl.unregisterAutoCloseDocument(copy.id);
    }, { commandName: "导出局部去除素材" });
  } catch (error) {
    const leftovers = await cleanupExport(folder, files);
    const warning = leftovers.length ? `\n以下文件未能自动清理，请检查目录：${leftovers.join("、")}` : "";
    throw new Error(`${stage}失败\n${errorMessage(error)}${warning}`);
  }

  if (result.issue) return result.message;
  delete session.group;
  delete session.framePreview;
  return `第 ${group.number} 组已导出 · ${sizeText(result.frame)}\n导出时 ${boundsText(result.frame)}\n${names.join("、")}\n裁剪副本已保留在 Photoshop 中。`;
}

async function cancelAdjustment(doc, session) {
  const { group } = session;
  let restored = false;
  await core.executeAsModal(async () => {
    requireActive(doc);
    const channel = await findGroupChannel(doc, group);
    if (!channel) return;
    await doc.selection.load(channel, constants.SelectionType.REPLACE);
    restored = true;
  }, { commandName: "结束取景调整" });
  delete session.group;
  delete session.framePreview;
  return restored
    ? `已载回 ${group.channelName} 中的目标选区，通道保留。`
    : "已结束调整。原通道已不存在，无法载回目标选区。";
}

async function runAction(operation, needsGroup, progress = "") {
  if (busy) return;
  busy = true;
  refreshPanel(progress);
  let message;
  try {
    const doc = activeDocument();
    if (!doc) return;
    const session = sessions.get(doc.id);
    if (needsGroup && !session?.group) throw new Error("请切回待调整组所属的原文档。");
    if (!needsGroup && session?.group) throw new Error("请先结束当前组的取景调整。");
    message = await operation(doc, session);
  } catch (error) {
    message = errorMessage(error);
  } finally {
    busy = false;
    refreshPanel(message);
  }
}

const promptList = document.getElementById("prompt-list");
const promptFeedback = document.getElementById("prompt-feedback");
const promptStorageFeedback = document.getElementById("prompt-storage-feedback");
const promptSavedFeedback = document.getElementById("prompt-saved-feedback");
const retryPromptLoadButton = document.getElementById("retry-prompt-load");
const addPromptButton = document.getElementById("add-prompt");
const promptFormView = document.getElementById("prompt-form-view");
const promptFormFeedback = document.getElementById("prompt-form-feedback");
const savePromptButton = document.getElementById("save-prompt");
const cancelPromptButton = document.getElementById("cancel-prompt");
const promptFields = {
  summary: {
    input: document.getElementById("prompt-summary"),
    feedback: document.getElementById("prompt-summary-error")
  },
  body: {
    input: document.getElementById("prompt-body"),
    feedback: document.getElementById("prompt-body-error")
  }
};
const customPromptStore = createCustomPromptStore(storage, promptPresets);
const promptRows = [];
let copyingPrompt = false;
let customPrompts;
let promptLoadTask;
let promptLoadFailed = false;
let savingPrompt = false;
let promptSaveNeedsReload = false;
let promptListScrollTop = 0;

function setPromptMessage(element, message = "") {
  element.textContent = message;
  element.style.display = message ? "block" : "none";
}

async function copyPrompt(body) {
  if (copyingPrompt) return;
  copyingPrompt = true;
  setPromptMessage(promptSavedFeedback);
  promptFeedback.textContent = "";
  for (const row of promptRows) row.setAttribute("aria-disabled", "true");
  try {
    await navigator.clipboard.setContent({ "text/plain": body });
    promptFeedback.textContent = "已复制提示词";
  } catch {
    promptFeedback.textContent = "复制失败，请再点一次重试";
  } finally {
    copyingPrompt = false;
    for (const row of promptRows) row.setAttribute("aria-disabled", "false");
  }
}

function appendPromptRow(entry) {
  // UXP 的原生按钮使用单行标签，摘要需要可换行的块元素。
  const row = document.createElement("div");
  row.setAttribute("role", "button");
  row.setAttribute("tabindex", "0");
  row.setAttribute("aria-disabled", String(copyingPrompt));
  row.className = "prompt-entry";
  row.id = `prompt-${entry.id}`;
  row.textContent = entry.summary;
  row.addEventListener("click", () => copyPrompt(entry.body));
  row.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!event.repeat) return copyPrompt(entry.body);
  });
  promptRows.push(row);
  promptList.appendChild(row);
}

function appendPromptGroup(title, entries) {
  if (!entries.length) return;
  const heading = document.createElement("div");
  heading.className = "prompt-group-title";
  heading.textContent = title;
  promptList.appendChild(heading);
  for (const entry of entries) appendPromptRow(entry);
}

function renderPromptList() {
  while (promptList.firstChild) promptList.removeChild(promptList.firstChild);
  promptRows.length = 0;
  appendPromptGroup("内置", promptPresets);
  appendPromptGroup("自定义", customPrompts?.entries || []);
}

function updatePromptStorageFeedback() {
  const skipped = customPrompts?.skippedCount || 0;
  promptStorageFeedback.textContent = promptLoadTask ? "正在读取自定义提示词…"
    : promptLoadFailed ? "无法读取自定义提示词"
    : skipped ? `${skipped} 条自定义提示词未加载` : "";
  retryPromptLoadButton.style.display = !promptLoadTask && (promptLoadFailed || skipped) ? "flex" : "none";
  addPromptButton.disabled = Boolean(promptLoadTask || promptLoadFailed || !customPrompts);
}

function loadCustomPrompts() {
  if (promptLoadTask) return promptLoadTask;
  promptLoadTask = customPromptStore.load().then(result => {
    customPrompts = result;
    promptLoadFailed = false;
    if (promptLibraryView.style.display === "flex") renderPromptList();
  }, () => {
    promptLoadFailed = true;
  }).finally(() => {
    promptLoadTask = undefined;
    if (promptLibraryView.style.display === "flex") updatePromptStorageFeedback();
  });
  updatePromptStorageFeedback();
  return promptLoadTask;
}

function showPromptLibrary(visible) {
  mainView.style.display = visible ? "none" : "flex";
  promptLibraryView.style.display = visible ? "flex" : "none";
  if (visible) {
    promptFeedback.textContent = "";
    setPromptMessage(promptSavedFeedback);
    renderPromptList();
    updatePromptStorageFeedback();
    if (!customPrompts && !promptLoadFailed) return loadCustomPrompts();
  }
}

function setPromptFieldError(field, message = "") {
  const { input, feedback } = promptFields[field];
  input.setAttribute("aria-invalid", String(Boolean(message)));
  if (message) input.setAttribute("invalid", "");
  else input.removeAttribute("invalid");
  setPromptMessage(feedback, message);
}

function clearPromptFormErrors() {
  for (const field of Object.keys(promptFields)) setPromptFieldError(field);
  setPromptMessage(promptFormFeedback);
}

function clearPromptDraft() {
  for (const { input } of Object.values(promptFields)) input.value = "";
  clearPromptFormErrors();
}

function openPromptForm() {
  if (addPromptButton.disabled || promptLibraryView.style.display !== "flex") return;
  promptListScrollTop = promptList.scrollTop;
  clearPromptDraft();
  promptLibraryView.style.display = "none";
  promptFormView.style.display = "flex";
  promptFields.summary.input.focus();
}

function returnFromPromptForm() {
  clearPromptDraft();
  promptFormView.style.display = "none";
  promptLibraryView.style.display = "flex";
}

async function cancelPromptForm() {
  if (savingPrompt || promptFormView.style.display !== "flex") return;
  returnFromPromptForm();
  addPromptButton.focus();
  if (promptSaveNeedsReload) {
    promptSaveNeedsReload = false;
    await loadCustomPrompts();
    if (promptLibraryView.style.display !== "flex") return;
  }
  promptList.scrollTop = Math.max(0, Math.min(promptListScrollTop, promptList.scrollHeight - promptList.clientHeight));
}

function setPromptSaving(saving) {
  savingPrompt = saving;
  for (const { input } of Object.values(promptFields)) input.disabled = saving;
  savePromptButton.disabled = saving;
  cancelPromptButton.disabled = saving;
}

function showPromptFieldError({ field, message }) {
  setPromptFieldError(field, message);
  promptFields[field].input.focus();
}

async function savePrompt() {
  if (savingPrompt || promptFormView.style.display !== "flex") return;
  clearPromptFormErrors();
  const summary = promptFields.summary.input.value;
  const body = promptFields.body.input.value;
  const problem = validatePromptDraft(summary, body, [...promptPresets, ...customPrompts.entries]);
  if (problem) {
    showPromptFieldError(problem);
    return;
  }

  setPromptSaving(true);
  setPromptMessage(promptFormFeedback, "正在保存提示词…");
  let record;
  try {
    record = await customPromptStore.append(summary, body);
  } catch (error) {
    promptSaveNeedsReload = true;
    setPromptSaving(false);
    if (error?.field && promptFields[error.field]) {
      setPromptMessage(promptFormFeedback);
      showPromptFieldError(error);
    } else {
      setPromptMessage(promptFormFeedback, error?.publicationUnconfirmed ? error.message : "保存失败，请重试");
    }
    return;
  }
  if (promptSaveNeedsReload) {
    promptSaveNeedsReload = false;
    // 失败期间可能已经发布了记录；重新读取以恢复完整列表和警告状态。
    await loadCustomPrompts();
  }
  if (!customPrompts.entries.some(entry => entry.id === record.id)) {
    // 即使重新读取失败，也保留本次已经核实的记录。
    customPrompts.entries.push(record);
    customPrompts.entries.sort((a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id));
  }
  setPromptSaving(false);
  returnFromPromptForm();
  renderPromptList();
  updatePromptStorageFeedback();
  promptFeedback.textContent = "";
  setPromptMessage(promptSavedFeedback, "已保存提示词");
  const row = promptRows.find(row => row.id === `prompt-${record.id}`);
  if (!row) return;
  // UXP 的首个动画帧仍可能使用重绘前的布局，等待列表完成布局再定位。
  setTimeout(() => {
    if (promptLibraryView.style.display !== "flex" || !promptRows.includes(row) ||
        !promptSavedFeedback.textContent) return;
    row.focus();
    const rowTop = promptList.scrollTop + row.getBoundingClientRect().top - promptList.getBoundingClientRect().top;
    promptList.scrollTop = Math.max(0, Math.min(rowTop, promptList.scrollHeight - promptList.clientHeight));
  }, 150);
}

entrypoints.setup({
  panels: {
    removalPrep: { show: () => refreshPanel() }
  }
});
document.getElementById("open-prompt-library").addEventListener("click", () => showPromptLibrary(true));
document.getElementById("close-prompt-library").addEventListener("click", () => showPromptLibrary(false));
retryPromptLoadButton.addEventListener("click", loadCustomPrompts);
addPromptButton.addEventListener("click", openPromptForm);
savePromptButton.addEventListener("click", savePrompt);
cancelPromptButton.addEventListener("click", cancelPromptForm);
for (const [field, { input }] of Object.entries(promptFields)) {
  input.addEventListener("input", () => setPromptFieldError(field));
}
inspectButton.addEventListener("click", () => refreshPanel(""));
createButton.addEventListener("click", () => runAction(createGroup, false));
checkButton.addEventListener("click", () => runAction(checkFrame, true));
exportButton.addEventListener("click", () => runAction(exportGroup, true, "正在导出素材…"));
expandButton.addEventListener("click", () => runAction((doc, session) => repairFrame(doc, session, false), true));
previewButton.addEventListener("click", () => runAction(previewRectangle, true));
applyButton.addEventListener("click", () => runAction((doc, session) => repairFrame(doc, session, true), true));
cancelRepairButton.addEventListener("click", () => runAction(cancelRepair, true));
folderButton.addEventListener("click", () => runAction(changeFolder, true));
cancelButton.addEventListener("click", () => runAction(cancelAdjustment, true));

const documentEvents = [
  "make", "open", "select", "close", "modalJavaScriptScopeExit",
  "set", "transform", "move", "undoEvent", "canvasSize", "imageSize", "crop"
];
action.addNotificationListener(documentEvents, event => {
  if (busy) return;
  if (event === "close" || activeDocument()?.id !== displayedDocumentId) {
    refreshPanel();
    return;
  }
  // 同一手势可能产生多条通知。合并后只读取边界，不载入通道。
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if (!busy) refreshPanel();
  }, 80);
});
