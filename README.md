# dsh-session-find-bar（会话内查找）

[![GitHub release](https://img.shields.io/github/v/release/LvienOeria/dsh-session-find-bar?style=flat-square&color=4c6ef5&label=release)](https://github.com/LvienOeria/dsh-session-find-bar/releases)
[![License](https://img.shields.io/github/license/LvienOeria/dsh-session-find-bar?style=flat-square&color=4c6ef5)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.2-4c6ef5?style=flat-square)](#兼容性)

[English](./README.en.md)

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）补上**极简的对话内 Ctrl+F 查找条**。它只查当前会话，走 DSH 本机全文索引——不调用模型、不发外部网络请求、不花额外 token。

## 用 DSH 帮你安装（推荐）

复制下面这段话，粘贴给任意一个支持工具调用的 DSH 对话，让它帮你装好并告诉你结果：

```text
请帮我安装 DSH 插件 dsh-session-find-bar——一个极简的会话内 Ctrl+F 查找条，只搜索用户提问和助手回复正文。
仓库：https://github.com/LvienOeria/dsh-session-find-bar（仓库根目录就是完整的 DSH bundle，没有运行时依赖、不需要构建；从默认分支 main 安装即可）。
1. 用插件管理器从这个 GitHub 地址安装，或执行：dsh plugin --profile <你的 profile> add github:LvienOeria/dsh-session-find-bar
2. 确认这个 bundle 已经启用（名称「会话内查找」/ Session find bar）；如果界面没有热重载，请重启 DSH 或刷新页面。
3. 安装完后告诉我结果和怎么用（按 Ctrl+F，或点会话顶栏的搜索图标）。如果失败，请把错误信息发给我。
```

想用英文提示词的话，[README.en.md](./README.en.md#install-with-dsh-copy-this-to-your-dsh-agent) 里有一份。手动安装步骤见下方[安装](#安装)。

## 为什么需要

DSH 桌面端没有浏览器那种对话页查找条，`Ctrl+F` 只在代码查看器里代表“文件内查找”。这个插件用最小的交互形态把这件事补回来。

## 用法

| 操作 | 效果 |
|---|---|
| `Ctrl+F`（macOS `Cmd+F`） | 打开查找条并聚焦输入框；查找条已打开时再按会全选当前文字。 |
| 输入关键词 | 短暂防抖后经本机索引检索当前会话，并先跳到返回页里最新一处命中（通常就在你正在读的底部附近），滚动到视野内并给关键词染色。 |
| `Enter` / `Shift+Enter` | 下一处 / 上一处，循环切换。 |
| `Esc` | 关闭查找条、清除高亮并恢复焦点。 |
| 会话顶栏的搜索图标 | 与 `Ctrl+F` 相同，方便发现。 |
| 按住查找条左侧的握柄拖动 | 把查找条移到窗口内任意位置；位置会在再次打开和刷新后记住。 |
| 双击握柄 | 让查找条回到会话顶栏下方、右上角的默认位置。 |

状态显示 `当前 / 总数`，总数按**位置**计：每条用户提问算一处，同一轮里助手的全部回答文字算一处。一轮助手工作可能产生多条助手消息（工具调用之间的中间说明加上最终回答），Chat 会把它们连成一篇回答显示，因此只计一处，这段文字里所有命中词一起高亮。只有达到单次查询的安全上限（5,000 条或 600 个索引页）时，后面才会出现 `+`。

查找条是半透明磨砂玻璃胶囊，带柔和阴影，不使用硬描边或闪烁边框；颜色取自 DSH 主题变量（因此跟随 DSH 的浅色/深色主题，默认随系统切换），并在支持的平台上叠加背景模糊与饱和度。

## 搜什么

查找条通过 DSH 的本地会话全文索引（`ctx.sessionSearch.searchSession`）只在**当前会话**里检索对话中真正显示出来的文字：

- 用户提问；
- 助手回复。

**不检索**：助手思考内容、工具调用、工具结果和会话标题。思考和工具活动位于折叠或摘要卡片里，不保证有可见文字可以高亮（标题也没有可滚动到的对话位置），所以查找范围刻意限定在可见的问答正文。

所有内容都留在本机：浏览器只通过 DSH 自己的 Remote 通道调用两个只读 Host 方法 `sessionFind/search`、`sessionFind/locate`，Host 只读本地索引和本地会话日志，不把内容发给模型或网络。

**高亮只落在可见的消息正文上，而且对准正确的位置。** 一条结果对应一个可见位置：一条用户提问，或同一轮里助手的全部回答文字。一轮助手工作可能发出多条助手消息（工具调用之间的中间说明加上最终回答），Chat 会把它们连续显示成一篇回答，所以它们合并为一条结果，这段文字里的所有命中词一起高亮。每个索引事件都用精确节点键映射到自己的 DOM 块——助手消息用 `(turn, step)` 键，提问用消息 id——这样合并后的结果不会漂到相邻回复上。在这些块内部，只高亮渲染出来的提问/回复正文：思考行（“思考…”预览及其展开内容）、上下文注入行、工具行都被明确排除——所以即使某个词也出现在模型思考里，也绝不会被染上高亮。

## 行为与限制

- **依赖本机索引**：部署里没有可用的 `sessionSearch` 服务时，查找条会提示本机索引不可用，不会退化成更慢的全文扫描。
- **全部命中，不止一页**：提供方把单页限制在配置的 `maxLimit`（默认 100）。插件在某一页提示还有更多时，自动按事件序号范围二分继续取，直到把本机索引里的命中取全，所以总数覆盖全部命中，每一条都可以跳转。结果按对话位置（事件序号）排列。单次查询设 5,000 条、600 个索引页的安全上限，避免极端查询卡住界面；只有达到上限时计数后才出现 `+`。
- **早期历史按需加载**：跳到旧命中会让对话通过 `loadThrough` 翻页到该事件，长会话会先显示“正在加载历史…”。只有对话实际渲染出来的内容才能滚动定位；已被替换、不在转写里的命中会提示“这一条暂时无法定位”。
- **仅 Chat 视图**：只在主面板处于对话页时响应。会话顶栏被各对话视图共用，但只有对话（Chat）视图有可滚动的消息块；在 Trajectory 等其他视图里，查找条会提示“仅对话视图可用”，不返回结果。焦点在代码查看器里时 `Ctrl+F` 仍归代码查看器；有对话框或菜单打开时快捷键不生效。
- **折叠内容尽力展开**：滚动前会展开目标块 `hidden="until-found"` 的祖先，折叠起来的助手内容里的命中也能显示；具体显示多少仍取决于 DSH 自身的展示模式。

## 安装

> **推荐：**把上面「用 DSH 帮你安装」里的那段话复制给 DSH agent，让它替你完成下面的步骤；下面的手动方式留作参考。

**从 GitHub 安装（当前方式）**：把这个仓库作为 profile bundle 安装，例如用 DSH CLI：

```sh
dsh plugin --profile desktop add github:LvienOeria/dsh-session-find-bar
```

或者在**插件 → 添加插件**里填仓库地址 `https://github.com/LvienOeria/dsh-session-find-bar`（或它的 `/tarball/main` 地址）。如果新加的 bundle 没有热重载，请重启一次 DSH。

本地目录安装：**插件 → 添加插件** 里填这个目录的绝对路径。

等这个包发布到 npm 后，插件管理器里直接输入 `dsh-session-find-bar`（或 `dsh plugin --profile desktop add dsh-session-find-bar`）也可以。插件没有运行时依赖、没有构建步骤。

源码仓库：<https://github.com/LvienOeria/dsh-session-find-bar>；目录结构：`index.js`（Host Remote）、`client.js`（浏览器端）、`cordis.patch.yml`（bundle 行）、`locale/`、`icon.svg`、`README*.md`。

## 兼容性

- DSH `^0.4.0-rc.2`（写在 `engines.dsh`），Desktop 与 Web 均可用。
- 无第三方运行时依赖、无构建步骤：纯 JavaScript，`index.js` 是 Host Remote，`client.js` 是浏览器端。

## 隐私

检索与事件读取都发生在原本就保存会话的 Host 本机。插件不创建账号、不收集遥测、不发起外部请求。

## 许可证

MIT，见 [LICENSE](./LICENSE)。
