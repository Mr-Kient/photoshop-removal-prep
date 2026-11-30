const { action, app, constants, core } = require("photoshop");
const { entrypoints, storage } = require("uxp");

const sessions = new Map();
const sides = ["left", "top", "right", "bottom"];
const inspectButton = document.getElementById("inspect");
const createButton = document.getElementById("create-group");
const checkButton = document.getElementById("check-frame");
const exportButton = document.getElementById("export-group");
const folderButton = document.getElementById("change-folder");
const cancelButton = document.getElementById("cancel-adjustment");
const status = document.getElementById("status");
const feedback = document.getElementById("feedback");
let busy = false;
let displayedDocumentId;

function activeDocument() {
  return app.documents.length ? app.activeDocument : null;
}

function sizeText(bounds) {
  return `${bounds.right - bounds.left} × ${bounds.bottom - bounds.top} px`;
}

function errorMessage(error) {
  // Photoshop 也会以字符串拒绝模态操作。
  return error?.message || String(error).replace(/^Error:\s*/, "");
}

function refreshPanel(message = "") {
  let doc;
  try {
    const openIds = new Set();
    app.documents.forEach(openDoc => openIds.add(openDoc.id));
    for (const id of sessions.keys()) {
      if (!openIds.has(id)) sessions.delete(id);
    }

    doc = activeDocument();
    displayedDocumentId = doc?.id;
    if (doc) {
      const bounds = doc.selection.bounds;
      const selection = bounds ? `选区外接矩形 ${sizeText(bounds)}` : "当前没有活动选区";
      status.textContent = `${doc.title}\n画布 ${doc.width} × ${doc.height} px\n${selection}`;
    } else {
      status.textContent = "请先打开一个 Photoshop 文档。";
    }
  } catch (error) {
    status.textContent = `读取文档失败：${errorMessage(error)}`;
  }

  const session = sessions.get(doc?.id);
  const group = session?.group;
  const instructions = group
    ? `第 ${group.number} 组 · ${group.channelName}\n素材目录：${session.folder.name}\n用「选择 → 变换选区」调整取景，或重画无羽化的矩形。`
    : "";
  feedback.textContent = [instructions, message].filter(Boolean).join("\n");
  inspectButton.disabled = busy;
  createButton.disabled = busy || Boolean(group);
  checkButton.disabled = busy || !group;
  exportButton.disabled = busy || !group;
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
  return `建议取景 ${sizeText(frame)}`;
}

async function validateFrame(doc, group, hostControl) {
  requireActive(doc);
  const { canvas, target } = group;
  if (doc.width !== canvas.right || doc.height !== canvas.bottom) {
    throw new Error("画布尺寸已变化，请结束调整后重新建组。");
  }

  const bounds = doc.selection.bounds;
  if (!hasArea(bounds)) throw new Error("当前没有取景框，请在画布上重画矩形选区。");
  const { left, top, right, bottom } = bounds;
  const frame = { left, top, right, bottom };
  if (!doc.selection.solid || !sides.every(side => Number.isInteger(frame[side]))) {
    throw new Error("请重画无羽化、填满像素的矩形选区。");
  }
  if (!contains(canvas, frame)) throw new Error("取景框须位于画布内，请移回画布或重画。");
  if (!contains(frame, target)) throw new Error("取景框截到了目标，请扩大矩形以覆盖整组。");

  const channel = await findGroupChannel(doc, group);
  if (!channel || channel.name !== group.channelName) {
    throw new Error(`找不到本组的 ${group.channelName} 通道，请结束调整后重新建组。`);
  }

  // 暂时载入通道读边界，回滚选区变更以保留用户刚确认的矩形。
  const history = await hostControl.suspendHistory({ documentID: doc.id, name: "校验取景框" });
  await doc.selection.load(channel, constants.SelectionType.REPLACE);
  const savedTarget = targetBounds(doc.selection, canvas);
  await hostControl.resumeHistory(history, false);
  if (!sameBounds(savedTarget, target)) {
    throw new Error(`${group.channelName} 的目标范围已变化，请结束调整后重新建组。`);
  }
  return frame;
}

async function checkFrame(doc, { group }) {
  let frame;
  await core.executeAsModal(async ({ hostControl }) => {
    frame = await validateFrame(doc, group, hostControl);
  }, { commandName: "校验取景框" });
  return `取景框有效 · ${sizeText(frame)}`;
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

  let frame;
  try {
    await requireAvailableNames(folder, names);
    await core.executeAsModal(async context => {
      const { hostControl } = context;
      frame = await validateFrame(doc, group, hostControl);
      const copy = await doc.duplicate(`${doc.title} · 第 ${group.number} 组`, true);
      await hostControl.registerAutoCloseDocument(copy.id);
      await copy.selection.deselect();
      await copy.crop(frame);
      if (copy.width !== frame.right - frame.left || copy.height !== frame.bottom - frame.top) {
        throw new Error("裁剪副本尺寸与最终取景框不符。");
      }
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

      await stagePng(copy, "source");
      const marker = await addReferenceLayer(copy, group.channelName);
      await stagePng(copy, "reference");
      marker.visible = false;

      for (const [index, file] of files.entries()) {
        const name = names[index];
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
      await hostControl.unregisterAutoCloseDocument(copy.id);
    }, { commandName: "导出局部去除素材" });
  } catch (error) {
    const leftovers = await cleanupExport(folder, files);
    const warning = leftovers.length ? `\n以下文件未能自动清理，请检查目录：${leftovers.join("、")}` : "";
    throw new Error(`导出失败：${errorMessage(error)}${warning}`);
  }

  delete session.group;
  return `第 ${group.number} 组已导出 · ${sizeText(frame)}\n${names.join("、")}\n裁剪副本已保留在 Photoshop 中。`;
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

entrypoints.setup({
  panels: {
    removalPrep: { show: () => refreshPanel() }
  }
});
inspectButton.addEventListener("click", () => refreshPanel());
createButton.addEventListener("click", () => runAction(createGroup, false));
checkButton.addEventListener("click", () => runAction(checkFrame, true));
exportButton.addEventListener("click", () => runAction(exportGroup, true, "正在导出素材…"));
folderButton.addEventListener("click", () => runAction(changeFolder, true));
cancelButton.addEventListener("click", () => runAction(cancelAdjustment, true));

const documentEvents = ["make", "open", "select", "close", "modalJavaScriptScopeExit"];
action.addNotificationListener(documentEvents, event => {
  if (!busy && (event === "close" || activeDocument()?.id !== displayedDocumentId)) refreshPanel();
});
