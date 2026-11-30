# Photoshop 局部去除素材

为风光摄影后期准备局部修复素材。在 Photoshop 中圈好游客、杂物及相关阴影后，摄影师主动建立一组，调整背景取景，再导出交给 ChatGPT 的原图和标记图。生成结果由摄影师手动调色、自由变换和蒙版拼接。

## 当前交付

本仓库包含可供 UXP Developer Tool 加载的面板入口、宿主连接检查和首版开发文档。面板当前提供“检查当前文档和选区”，用来验证开发环境。建组与导出属于下一阶段的实现目标。

| 要查的内容 | 入口 |
| --- | --- |
| 为什么在这里结束自动化，为什么保留原尺寸 | [架构决策记录](docs/adr/0001-preparation-workflow.md) |
| 面板、Photoshop 选区、通道与文件如何协作 | [设计文档](docs/design.md) |
| 首版功能、边界行为和实机验收样例 | [规格文档](docs/specification.md) |
| 从面板验证到多组导出的实施顺序和阶段验收 | [四阶段开发计划](docs/development-plan.md) |
| 已完成的项目变更和验证记录 | [变更日志](CHANGELOG.md) |

## 在本机开发

从仓库根目录运行 `npm run check`。项目使用原生 JavaScript，Node 只负责开发检查；插件运行时由 Photoshop 提供 `photoshop` 和 `uxp` 模块。直接加载源码即可，无需安装 npm 依赖或编译产物。

1. 启动 Photoshop。通过 Creative Cloud 桌面应用安装 **UXP Developer Tool**，在开发工具和 Photoshop 中启用开发者模式。工具首次启用时可能需要系统管理员授权。[Adobe 安装说明](https://developer.adobe.com/photoshop/uxp/2022/guides/devtool/installation) · [开发模式说明](https://developer.adobe.com/uxp/guides/how-to/udt-deep-dive/)
2. 在开发工具中选 **Add Plugin**，选取仓库里的 [plugin/manifest.json](plugin/manifest.json)。确认已连接 Photoshop，点击 **Load**。修改面板后使用 **Reload** 或 **Watch**。[Adobe 加载与调试说明](https://developer.adobe.com/uxp/guides/how-to/udt-deep-dive/plugin-workflows)
3. 在 Photoshop 的“增效工具 / Plugins”菜单中打开“局部去除素材”。打开照片，用任意选择工具建立像素选区，点“检查当前文档和选区”。对照文档标题、画布尺寸和选区外接矩形尺寸；取消选区后再点一次，应显示“当前没有活动选区”。

建项机器为 Apple Silicon Mac，已检测到 Photoshop 27.8.0、Node.js 25.9.0 和 npm 11.12.1。摄影师已确认 UXP Developer Tool 连接到 Photoshop，插件状态为 **Loaded**（UXP 9.3.0）。本地检查使用模拟宿主；面板读数和规格中的图像验收待实机执行。
