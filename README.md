# Photoshop 局部去除素材

为风光摄影后期准备局部修复素材。在 Photoshop 中圈好游客、杂物及相关阴影后，摄影师主动建立一组，调整背景取景，再导出交给 ChatGPT 的原图和标记图。生成结果由摄影师手动调色、自由变换和蒙版拼接。

## 当前交付

下载 [局部去除素材 0.1.0 安装包](releases/v0.1.0/photoshop-removal-prep-0.1.0.ccx)，双击后按 Creative Cloud 提示安装。使用入口为 Photoshop 的“增效工具 → 局部去除素材”。[安装与使用指南](docs/guides/usage.md)

0.2.0 候选版已加入提示词库。点击内置摘要复制完整提示词，为同组的 `source_n.png`（Image 1）和 `reference_n.png`（Image 2）提供生成指令。[候选安装包](releases/v0.2.0/photoshop-removal-prep-0.2.0.ccx) · [验收记录](docs/prompt-library/development-plan.md#020-候选版验收记录)

0.3.0 候选版支持在提示词库中新增并本机保存多套自定义提示词。已在 Photoshop 27.8.0 上通过独立安装版升级、新增、重启、复制和摄影素材导出回归。[0.3.0 候选安装包](releases/v0.3.0/photoshop-removal-prep-0.3.0.ccx) · [自定义提示词验收记录](docs/custom-prompts/development-plan.md#阶段四--回归素材工作流并验证安装版)

1. 在 Photoshop 选好整组目标，点击“建立一组”。首次为当前文档选择素材目录，面板将选区保存为 `AI_MASKn`，并在画布上给出建议矩形。
2. 用“选择 → 变换选区”平移或沿轴缩放，按回车提交。也可用矩形选框工具选择“新选区”，将羽化设为 0 像素，从框外起笔重画。点击“校验取景框”查看边界、宽高和覆盖情况。
3. 点击“按当前矩形导出”生成同尺寸的 `source_n.png` 和 `reference_n.png`。两张图均为 8 位 sRGB，参考图按已保存的目标叠加 35% 纯红色。Photoshop 会保留显示干净画面的裁剪副本，可通过“图像 → 图像大小”查看尺寸。
4. 导出成功后，切回原文档即可建立下一组。若遇到同名文件或目录写入失败，可点“更换素材目录”，沿用当前组号、通道和矩形重试。若要结束此次调整，点击“结束本次调整”可载回该组的目标选区并保留通道。

源码开发版会逐边报告覆盖缺口，例如“左边截掉目标 1 px，请向左扩展至少 1 px”。可点“扩展至完整目标”补足缺边，或为非实心选区预览并应用外接矩形。若校验通过但导出失败，查看导出按钮下方的失败阶段和 Photoshop 原文。 [调整与重试](docs/guides/usage.md#调整与重试)

| 要查的内容 | 入口 |
| --- | --- |
| 用 CCX 安装插件，并从目标选区导出素材 | [安装与使用指南](docs/guides/usage.md) |
| 从源码生成独立安装包并验收 | [打包指南](docs/guides/packaging.md) |
| 为什么在这里结束自动化，为什么保留原尺寸 | [架构决策记录](docs/adr/0001-preparation-workflow.md) |
| 面板、Photoshop 选区、通道与文件如何协作 | [设计文档](docs/preparation-workflow/design.md) |
| 首版功能、边界行为和实机验收样例 | [规格文档](docs/preparation-workflow/specification.md) |
| 从面板验证到多组导出的实施顺序和阶段验收 | [四阶段开发计划](docs/preparation-workflow/development-plan.md) |
| 已完成的项目变更和验证记录 | [变更日志](CHANGELOG.md) |

## 在本机开发

从仓库根目录运行 `npm run check`。项目使用原生 JavaScript，Node 只负责开发检查；插件运行时由 Photoshop 提供 `photoshop` 和 `uxp` 模块。直接加载源码即可，无需安装 npm 依赖或编译产物。

1. 启动 Photoshop。通过 Creative Cloud 桌面应用安装 **UXP Developer Tool**，在开发工具和 Photoshop 中启用开发者模式。工具首次启用时可能需要系统管理员授权。[Adobe 安装说明](https://developer.adobe.com/photoshop/uxp/2022/guides/devtool/installation) · [开发模式说明](https://developer.adobe.com/uxp/guides/how-to/udt-deep-dive/)
2. 在开发工具中选 **Add Plugin**，选取仓库里的 [plugin/manifest.json](plugin/manifest.json)。确认已连接 Photoshop，点击 **Load**。修改面板后使用 **Reload** 或 **Watch**。[Adobe 加载与调试说明](https://developer.adobe.com/uxp/guides/how-to/udt-deep-dive/plugin-workflows)
3. 在 Photoshop 的“增效工具 / Plugins”菜单中打开“局部去除素材”。打开照片，用任意选择工具建立像素选区，点“检查当前文档和选区”。对照文档标题、画布尺寸和选区外接矩形尺寸；取消选区后再点一次，应显示“当前没有活动选区”。

建项机器为 Apple Silicon Mac，使用 Photoshop 27.8.0（UXP 9.3.0）、Node.js 25.9.0 和 npm 11.12.1。本地检查使用模拟宿主，实机结果见实施计划。[验收记录](docs/preparation-workflow/development-plan.md)
