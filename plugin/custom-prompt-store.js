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

  async function append(summary, body) {
    assertValidDraft(summary, body);
    summary = summary.trim();

    let directory = await getDirectory();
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
      let canClean = true;
      try {
        await temporary.write(JSON.stringify(record), { format: formats.utf8 });
        if (!sameRecord(record, await readRecord(temporary, record.id))) {
          throw new Error("提示词写入校验失败");
        }
        canClean = false;
        try {
          await temporary.moveTo(directory, { newName: name, overwrite: false });
          return record;
        } catch (error) {
          // 改名可能已完成，也可能是另一个记录先占用了该序号。
          const target = (await directory.getEntries()).find(file => file.name.toLowerCase() === name);
          if (!target) {
            canClean = true;
            throw error;
          }
          const content = target.isFile ? await target.read({ format: formats.utf8 }) : null;
          canClean = true;
          let published;
          try { published = JSON.parse(content); } catch { /* 已占用的损坏记录仍然保留。 */ }
          if (sameRecord(record, published)) return record;
          // 重新扫描后分配序号，并重新检查摘要是否重复。
        }
      } finally {
        if (canClean) {
          // 只清理原待提交文件名；改名后的正式记录绝不能删除。
          try {
            const leftover = (await directory.getEntries()).find(file => file.name === temporaryName);
            if (leftover?.isFile) await leftover.delete();
          } catch {
            // 加载时会忽略待提交文件，保留它以便排查失败。
          }
        }
      }
    }
  }

  return { load, append };
}

module.exports = { createCustomPromptStore, validatePromptDraft };
