# 棋盘标注图标

应用只使用下表中的 30 个 SVG。原始文件来自用户提供的素材，可在仓库提交 `3e836d34c92b` 的 `svg-extracted/svg/` 中核对。`web/lib/glyphs.ts` 中的 `NAG_ICONS` 决定侧栏、展开窗口、棋盘、步序、预览、导出及桌面包使用的图标，按从左到右、从上到下排列。文件名均以 `.svg` 结尾。

| 第一排 | 第二排 | 第三排 |
| --- | --- | --- |
| 备选着法 · 009-alternative | 优秀 · 023-excellent | 认输 · 035-resign_black |
| 最佳着 · 010-best | 快速获胜 · 024-fast_win | 尖锐局面 · 037-sharp |
| 严重失误 · 011-blunder | 挂子 · 025-free_piece | 威胁 · 040-threat |
| 理论着 · 012-book | 双向标记 · 026-exe | 超时 · 041-Axe |
| 妙手 · 013-Brilliant | 关键着 · 027-great_find | 陷阱 · 043-tricky |
| 将死 · 015-checkmate_white | 强制着 · 028-forced | 重复局面 · 044-Ixe |
| 偏离 · 016-deviation | 好棋 · 029-good | 获胜 · 046-winner-white |
| 关键局面 · 018-critical | 不精确 · 030-inaccuracy | 警告 · 048-warning |
| 落败 · 020-defeat_white | 错失胜机 · 033-missed_win | 均势 · 049-equal |
| 和棋 · 021-draw_black | 失误 · 034-mistake | 错失机会 · 064-_jt |

`$5` 使用「陷阱」，`$10`、`$11`、`$12` 使用「均势」。没有对应图标的编号保留在原始棋谱或旧工程数据中，界面和成片不显示编号。工程保留实际赛果和双方信息。源码目录中另存的 6 个旧版配色不加载、不打包。

素材为用户提供的提取文件，原始权利人和授权未在目录中明确标注。本项目 Apache-2.0 声明不重新授权这些素材，见根目录 `THIRD_PARTY.md`。
