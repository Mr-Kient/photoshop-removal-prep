const { app } = require("photoshop");
const { entrypoints } = require("uxp");

function inspectDocument() {
  if (app.documents.length === 0) return "请先打开一个 Photoshop 文档。";

  const doc = app.activeDocument;
  const bounds = doc.selection.bounds;
  const selection = bounds
    ? `选区外接矩形 ${bounds.right - bounds.left} × ${bounds.bottom - bounds.top} px`
    : "当前没有活动选区";
  return `${doc.title}\n画布 ${doc.width} × ${doc.height} px\n${selection}`;
}

entrypoints.setup({ panels: { removalPrep: {} } });
document.getElementById("inspect").addEventListener("click", () => {
  const status = document.getElementById("status");
  try {
    status.textContent = inspectDocument();
  } catch (error) {
    status.textContent = `读取文档失败：${error.message}`;
  }
});
