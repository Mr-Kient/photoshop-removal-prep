const directoryName = "custom-prompts";
const recordVersion = 1;
const recordName = /^([1-9]\d*)\.json$/i;

function validSummary(summary) {
  return typeof summary === "string" && Boolean(summary.trim()) && !/[\r\n\u2028\u2029]/.test(summary);
}

function validBody(body) {
  return typeof body === "string" && Boolean(body.trim());
}

function validatePromptDraft(summary, body, entries = []) {
  const trimmed = typeof summary === "string" ? summary.trim() : "";
  if (!trimmed) return { field: "summary", message: "请输入摘要" };
  if (!validSummary(trimmed)) return { field: "summary", message: "摘要必须为单行文本" };
  if (entries.some(entry => entry.summary === trimmed)) {
    return { field: "summary", message: "已有同名提示词，请更换摘要" };
  }
  if (!validBody(body)) return { field: "body", message: "请输入提示词正文" };
  return null;
}

function assertValidDraft(summary, body, entries) {
  const problem = validatePromptDraft(summary, body, entries);
  if (!problem) return;
  const error = new Error(problem.message);
  error.field = problem.field;
  throw error;
}

function createCustomPromptStore(storage, presets) {
  const { localFileSystem, formats } = storage;
  let pendingPublication;
  let appendTask = Promise.resolve();

  async function getDirectory(create = false) {
    const root = await localFileSystem.getDataFolder();
    const find = async () => (await root.getEntries()).find(entry => entry.name === directoryName);
    let directory = await find();
    if (!directory && create) {
      try {
        directory = await root.createFolder(directoryName);
      } catch (error) {
        directory = await find();
        if (!directory) throw error;
      }
    }
    if (directory && !directory.isFolder) throw new Error("自定义提示词目录不可用");
    return directory;
  }

  async function readRecord(file, id) {
    if (!file.isFile) throw new Error("记录不是文件");
    const record = JSON.parse(await file.read({ format: formats.utf8 }));
    if (!record || record.schemaVersion !== recordVersion || record.id !== id ||
        !validSummary(record.summary) || record.summary !== record.summary.trim() || !validBody(record.body)) {
      throw new Error("自定义提示词记录格式无效");
    }
    return { schemaVersion: recordVersion, id, summary: record.summary, body: record.body };
  }

  async function scan(directory) {
    const entries = [];
    let skippedCount = 0;
    let maxSequence = 0;
    const files = (directory ? await directory.getEntries() : [])
      .map(file => ({ file, sequence: file.name.match(recordName)?.[1] }))
      .filter(({ sequence }) => sequence !== undefined)
      .sort((a, b) => a.sequence.length - b.sequence.length || a.sequence.localeCompare(b.sequence));
    const seen = new Set();
    for (const { file, sequence } of files) {
      maxSequence = Math.max(maxSequence, Number(sequence));
      try {
        const record = await readRecord(file, `custom-${sequence}`);
        if (seen.has(record.id)) throw new Error("记录 ID 重复");
        seen.add(record.id);
        entries.push(record);
      } catch {
        skippedCount++;
      }
    }
    return { entries, skippedCount, maxSequence };
  }

  async function load() {
    const { entries, skippedCount } = await scan(await getDirectory());
    return { entries, skippedCount };
  }

  function sameRecord(a, b) {
    return b && a.schemaVersion === b.schemaVersion && a.id === b.id && a.summary === b.summary && a.body === b.body;
  }

  async function cleanTemporary(directory, temporaryName) {
    try {
      // 只清理原待提交文件名；改名后的正式记录绝不能删除。
      const leftover = (await directory.getEntries()).find(file => file.name === temporaryName);
      if (leftover?.isFile) await leftover.delete();
    } catch {
      // 加载时会忽略待提交文件，保留它以便排查失败。
    }
  }

  function publicationUnconfirmed() {
    const error = new Error("无法确认保存结果，请重试");
    error.publicationUnconfirmed = true;
    return error;
  }

  async function resolvePublication(directory) {
    const { record, name, temporaryName } = pendingPublication;
    let target;
    let published;
    try {
      target = directory && (await directory.getEntries()).find(file => file.name.toLowerCase() === name);
      if (target?.isFile) {
        const content = await target.read({ format: formats.utf8 });
        try { published = JSON.parse(content); } catch { /* 已占用的损坏记录仍然保留。 */ }
      }
    } catch {
      // 无法确定改名是否完成，保留原目标和待提交文件供下一次核对。
      throw publicationUnconfirmed();
    }
    pendingPublication = undefined;
    if (directory) await cleanTemporary(directory, temporaryName);
    return { occupied: Boolean(target), published: sameRecord(record, published) ? record : undefined };
  }

  async function appendRecord(summary, body) {
    assertValidDraft(summary, body);
    summary = summary.trim();

    let directory;
    try {
      directory = await getDirectory();
    } catch (error) {
      if (pendingPublication) throw publicationUnconfirmed();
      throw error;
    }
    if (pendingPublication) {
      const { published } = await resolvePublication(directory);
      if (published) {
        if (published.summary === summary && published.body === body) return published;
        assertValidDraft(summary, body, [published]);
      }
    }
    while (true) {
      const { entries, maxSequence } = await scan(directory);
      assertValidDraft(summary, body, [...presets, ...entries]);
      if (!directory) {
        directory = await getDirectory(true);
        continue;
      }
      const sequence = maxSequence + 1;
      if (!Number.isSafeInteger(sequence)) throw new Error("自定义提示词序号超出范围");
      const record = { schemaVersion: recordVersion, id: `custom-${sequence}`, summary, body };
      const name = `${sequence}.json`;
      const temporaryName = `.pending-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
      const temporary = await directory.createFile(temporaryName, { overwrite: false });
      try {
        await temporary.write(JSON.stringify(record), { format: formats.utf8 });
        if (!sameRecord(record, await readRecord(temporary, record.id))) {
          throw new Error("提示词写入校验失败");
        }
      } catch (error) {
        await cleanTemporary(directory, temporaryName);
        throw error;
      }
      pendingPublication = { record, name, temporaryName };
      try {
        await temporary.moveTo(directory, { newName: name, overwrite: false });
        pendingPublication = undefined;
        return record;
      } catch (error) {
        const { occupied, published } = await resolvePublication(directory);
        if (published) return published;
        if (!occupied) throw error;
        // 重新扫描后分配序号，并重新检查摘要是否重复。
      }
    }
  }

  function append(summary, body) {
    const task = appendTask.then(() => appendRecord(summary, body));
    // 每次只处理一个发布目标，前一次失败后仍允许重试。
    appendTask = task.catch(() => {});
    return task;
  }

  return { load, append };
}

module.exports = { createCustomPromptStore, validatePromptDraft };
