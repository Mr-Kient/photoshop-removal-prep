# 变更日志

## 0.3.0 候选版 · 2026-12-23

- 提示词库支持新增多套本机自定义提示词。按摘要选择，点击或用 Enter、空格复制完整正文，自定义条目按保存顺序排列。
- 新增摘要和多行正文校验、保存后自动定位、草稿保留及失败重试。提示词存储独立于摄影文档和素材目录，重新启动 Photoshop 后可以继续使用。
- 开发版在 macOS 15.7.5、Photoshop 27.8.0、UXP 9.3.0 完成原生新增、复制、重载、重启和窄面板验收。模拟宿主验证写入及读取异常恢复、重复操作保护和新增提示词后的取景导出回归。
- 候选包已从 0.2.0 覆盖安装并通过原生面板新增、重启、复制与外部粘贴验收。在摄影样片上完成新增提示词后沿用原取景导出，并连续交付 501 × 271 px 和 211 × 261 px 两组 PNG。Windows 和最低 Photoshop 25.0 版本仍待实测。[阶段四验收记录](docs/custom-prompts/development-plan.md#阶段四--回归素材工作流并验证安装版)
- 候选包 SHA-256 为 `9562a80adf95583745a752bcd6efeb2396d07682975c2cdcb09edefd6a6a98c9`。[候选安装包](releases/v0.3.0/photoshop-removal-prep-0.3.0.ccx) · [使用指南](docs/guides/usage.md#保存自己的多套提示词030-候选版)

## 0.2.0 候选版 · 2026-12-02

- 面板新增提示词库，首条内置预设针对红色标记区域。点击摘要可复制完整英文提示词，在无文档时也可使用。
- 验证复制并返回后，可沿用当前组、目标通道、调整后的取景框和目录，导出 8 位 sRGB 的干净原图（Image 1）与红色标记参考图（Image 2）。
- Adobe 安装器验收、安装文件核对、模拟检查及摄影样片实机回归已通过。安装目录中的面板回调经实机脚本写入系统剪贴板，外部粘贴与规格逐字符一致。安装版面板的原生点击复制联测待补。[P1–P6 验收记录](docs/prompt-library/development-plan.md#020-候选版验收记录)
- 候选包 SHA-256 为 `b2b9d7243315eae9502aa9a36d9bb184d9682fd1c8768126350599ed48e84744`。[候选安装包](releases/v0.2.0/photoshop-removal-prep-0.2.0.ccx) · [使用指南](docs/guides/usage.md#复制并使用提示词)

## 0.1.0 · 2026-12-01

首个可独立安装的 Photoshop 版本。双击 CCX 可通过 Creative Cloud 安装。[安装包](releases/v0.1.0/photoshop-removal-prep-0.1.0.ccx) · [使用指南](docs/guides/usage.md) · [打包指南](docs/guides/packaging.md)

- 支持一张原片连续建立多组、调整矩形、输出成对的 8 位 sRGB PNG，并为每组保留裁剪副本。
- 增加同名保护、失败清理和换目录重试。补齐插件及面板两级图标，使用 Adobe 打包器生成 CCX。
- 在 macOS 的 Photoshop 27.8.0 上验证安装、摄影样图导出、多组编号、同名冲突与重试。真实面板按钮通过调试器触发。退出开发工具后再次安装并确认 Photoshop 原生菜单入口。[实机记录](docs/preparation-workflow/development-plan.md#发布验收-010)
- 安装包 SHA-256 为 `9a78734402ec860a26c8e360e1eefcb28c0b152504b70c2b5dbc8b22df1ad774`。

### 2026-11-30 · 阶段三

- 增加“按当前矩形导出”，生成同尺寸的 `source_n.png` 和 `reference_n.png`，嵌入 sRGB ICC。参考图按裁剪后的目标通道叠加普通模式、35% 不透明度的纯红色。
- 导出后保留裁剪副本并隐藏红色标记层。使用 Photoshop 27.8.0 对 8 位 sRGB、16 位 Adobe RGB 分层样片的导出文件做逐像素对照。[阶段三记录](docs/preparation-workflow/development-plan.md#阶段三--导出一对-png-并保留尺寸副本)

### 2026-11-30 · 阶段二

- 从当前文档与素材目录分配组号，将完整像素选区保存到 `AI_MASKn`，并给出限制在画布内的建议取景。
- 增加取景校验与取消恢复，按 Photoshop 文档保留待调整组。建组中断时回滚原选区和通道列表。
- 在 Photoshop 27.8.0 验证建议框、选框调整、无效取景提示和取消恢复，并对 16 位分离羽化选区做逐像素对照。[阶段二验收记录](docs/preparation-workflow/development-plan.md#阶段二--建立一组并在画布调整取景)

### 2026-11-30 · 阶段一

- 补齐 UXP 面板的 `show` 回调，修复开发工具显示 **Loaded** 时 Photoshop 面板无法初始化的问题。面板打开后读取当前状态，检查按钮可刷新读数。
- 扩充模拟宿主检查，覆盖面板回调、800 × 600 px 选区和切换文档。
- 实机截图确认面板能打开，并正确读取“未标题-1”的 1890 × 1417 px 画布及无选区状态。摄影师确认无文档、800 × 600 px 选区与切换文档均通过，阶段一验收完成。[阶段一验收](docs/preparation-workflow/development-plan.md#阶段一--验证宿主与选区读数)

### 2026-11-30 · 开发基线

- 建立原生 JavaScript UXP 面板“局部去除素材”，提供当前文档、画布尺寸及活动选区外接矩形的只读检查。
- 增加 `npm run check`，覆盖面板入口接线、无文档、无选区及选区尺寸的模拟宿主检查。
- 记录生成前素材准备的架构决策、设计、首版规格及四阶段开发计划。[实施计划](docs/preparation-workflow/development-plan.md)
- 摄影师已确认 UXP Developer Tool 中本插件状态为 **Loaded**，宿主为 Photoshop 27.8.0、UXP 9.3.0。
