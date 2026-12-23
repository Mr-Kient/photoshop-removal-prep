# 打包 Photoshop 插件

交付文件为一个 `.ccx`。打包者使用 Adobe UXP Developer Tool，摄影师通过 Creative Cloud 桌面应用安装。插件的全部运行文件都在 `plugin/` 下。当前候选包见 [0.3.0 安装包](../../releases/v0.3.0/photoshop-removal-prep-0.3.0.ccx)。

## 生成安装包

1. 在仓库根目录运行 `npm run check`。它检查 JavaScript 语法、面板接线及模拟宿主下的多组、冲突、回滚和重试。实机检查见下节。
2. 打开 `plugin/manifest.json`，核对 ID 为 `com.kient.photoshop.removalprep`、宿主为 `PS`、版本与根目录 `package.json` 一致。升级时保留 ID，并递增版本。当前源码使用原生 JavaScript，可直接打包。
3. 在 Adobe UXP Developer Tool 的 **Developer Workspace** 中点击 **Add Plugin**，选中 **plugin/manifest.json**。若已经添加，核对对应行的 ID。
4. 打开该行右端的 **… → Package**，选择插件源码目录之外的输出文件夹。保存生成的 CCX，保留文件扩展名。输出文件可重命名为 `photoshop-removal-prep-版本号.ccx`。[Adobe 打包指南](https://developer.adobe.com/uxp/guides/how-to/distribution/package/)
5. 在 macOS 上可运行 `unzip -l "安装包路径.ccx"` 查看内容。核对根目录的 `manifest.json`、`index.html`、`panel.js`、`prompt-presets.js`、`custom-prompt-store.js` 和 `icons/` 中的图标。清单应包含正确的版本、插件与面板图标，以及 `requiredPermissions.clipboard` 的值 `readAndWrite`。确认 CCX 中只有随插件交付的文件，没有本机自定义提示词记录。用 `shasum -a 256 "安装包路径.ccx"` 记录实际交付文件的校验值。

## 从安装包验收

1. 如已用开发工具加载相同 ID，先 **Unload**。保存正在编辑的工作；按安装器要求关闭 Photoshop，再按[安装与使用指南](usage.md)安装刚生成的 CCX。
2. 退出开发工具，重新打开 Photoshop，从“增效工具”打开面板。用一份工作副本选取两处不同目标，连续完成两组。检查原文档通道、四张 PNG 和两个保持打开的裁剪副本。
3. 对照[项目验收样例](../preparation-workflow/specification.md)复核位深、像素尺寸、标记范围，以及导出失败后能否沿用原组重试。将实机通过项、未通过项和宿主版本写入验证记录。
4. 在安装版面板打开提示词库，点击内置条目，再粘贴到外部纯文本编辑器。统一换行符后逐字符比对正文。建组并调整取景后，复测复制、返回、校验和导出，确认两张 PNG 与提示词中的 Image 1、Image 2 对应。[提示词库验收用例](../prompt-library/specification.md#验收用例)
5. 自 0.3.0 起，覆盖安装 0.2.0 后，在无文档状态完成新增两套提示词、复制、外部纯文本粘贴和 Photoshop 重启。再用摄影样片检验建组、改框、新增并复制提示词、返回及导出。[自定义提示词验收用例](../custom-prompts/specification.md#验收用例)
6. 验收通过后，发布已测试的同一份 CCX，随附版本号、SHA-256 和使用指南。安装侧只需要 CCX。[Adobe 独立安装指南](https://developer.adobe.com/uxp/guides/how-to/distribution/install/)
