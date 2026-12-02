# 提示词库首版规格与验收

摄影师从主面板点击“提示词库”，在二级面板按用途选择一项，点击该项即复制对应的完整生图提示词。首次交付包含一套内置提示词。用户添加、编辑和保存多套提示词属于后续版本。

## 首套预设

**列表摘要**　按红色标记移除人物、物体及其阴影和倒影

**复制正文**　以下代码块内的英文为验收基准。段间留一个空行，七条要求各占一行。复制内容从首字母 P 开始，到最后一个句号结束。需求消息中用于表示换行和列表的反斜杠按排版转义处理。

```text
Perform precise localized generative inpainting on Image 1.

Image 1 is the original photograph to be edited. Image 2 is a reference image showing the target removal region highlighted in red.

Remove all people, unwanted objects, and their associated cast shadows and reflections within the indicated region. Naturally reconstruct the occluded background, matching the surrounding architecture, ground textures, perspective, geometry and lighting.

CRITICAL REQUIREMENTS:
- Preserve the original framing and aspect ratio.
- Preserve the exact spatial positions of background features outside the removal region as closely as possible.
- Maintain the original exposure, white balance, colors, contrast, sharpness, photographic grain and depth of field.
- Do not beautify, recompose, denoise, sharpen or globally color-grade the image.
- Do not introduce new objects.
- Do not reproduce the red overlay.
- The result will be registered and composited back into a high-resolution photograph using a precise layer mask. Geometric consistency and seamless texture continuity are essential.

Return only the edited version of Image 1.
```

## 验收用例

| 编号 | 操作 | 通过条件 |
| --- | --- | --- |
| P1 导航 | 关闭所有文档，在剪贴板中放入已知文字；打开提示词库再返回 | 可进入列表，看见唯一预设的完整摘要。可回到主面板。仅浏览时，外部粘贴得到原有文字。 |
| P2 复制 | 点击首条摘要一次，在外部纯文本编辑器粘贴；再次点击并粘贴 | 两次都在写入成功后显示“已复制提示词”。粘贴内容与上面正文逐字符一致（比较时统一系统换行符），包括空行和七个行首短横线。 |
| P3 多条映射 | 在测试数据中追加正文不同的第二条，依次点击两行 | 列表按数据顺序显示两条摘要，每次复制内容与所点记录的正文相同。发布预设仍为一条。 |
| P4 失败与重试 | 模拟剪贴板写入被拒绝，再恢复写入并重试 | 第一次显示复制失败并留在列表，第二次写入成功。快速连点时同一时刻最多有一次写入。 |
| P5 工作流衔接 | 建组并调整取景框，进入提示词库复制后返回，再校验并导出 | 仍可按原组号和当前矩形导出对应的一对 PNG。导航和复制期间组通道、画布选区和已选目录均保留。 |
| P6 最小面板 | 在 260 × 340 px 尺寸打开列表 | 摘要可完整阅读，可点击条目、看到结果并返回。 |

相关文档：[设计](design.md) · [三阶段开发计划](development-plan.md)。
