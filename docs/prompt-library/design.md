# 提示词库交互与实现设计

## 从主面板进入和返回

在主面板底部“检查当前文档和选区”后增加次级按钮“提示词库”，保留“建立一组”和导出操作在主体区的位置。点击后在同一面板显示标题“提示词库”、说明“点击条目即可复制完整提示词”和可滚动的摘要列表，底部显示“返回”。按清单规定的最小尺寸 260 × 340 px 设计，长摘要换行，整行可点。

首条摘要为“按红色标记移除人物、物体及其阴影和倒影”。点击一次后留在列表，写入完成才显示“已复制提示词”。写入失败显示“复制失败，请再点一次重试”。反馈使用库内独立的 `aria-live` 区域。返回后可继续操作原来的组，主面板的取景读数、修正预览和导出反馈由原工作流管理。

## 数据与面板接线

| 位置 | 实现约定 |
| --- | --- |
| 插件内置数据 | 用有序数组保存记录。首条 `id` 为 `red-region-inpainting`，`summary` 供列表展示，`body` 保存规格中的多行英文。追加记录即可增加一行。 |
| `plugin/index.html` | 将现有主体及页脚作为主视图，另设库视图。切换可见性时保留两个视图的节点和事件绑定。 |
| `plugin/panel.js` | 按数组顺序渲染条目，每行绑定该记录，激活时传入其 `body`。导航和复制独立于要求活动文档的 `runAction`，无需进入 Photoshop 模态操作。 |
| `plugin/manifest.json` | 在已有 `requiredPermissions` 中补充 `clipboard: "readAndWrite"`。继续使用原面板入口。 |

## 剪贴板写入与反馈

在点击处理函数中调用 UXP 的 `navigator.clipboard.setContent({ "text/plain": entry.body })`。等待写入期间暂停条目激活，避免快速点击多行时异步写入顺序颠倒。成功或失败后恢复条目可用；重新进入列表时清空旧反馈。缺少写入接口和 Promise 被拒绝均进入失败分支。以从目标 Photoshop 宿主复制并粘贴到外部纯文本编辑器的结果确认接口兼容性。[Adobe UXP 剪贴板示例](https://developer.adobe.com/uxp/guides/how-to/recipes/clipboard/)

首版正文与用例见[功能规格](specification.md)，实现顺序见[开发计划](development-plan.md)。
