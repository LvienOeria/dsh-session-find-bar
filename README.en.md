# dsh-session-find-bar

[![GitHub release](https://img.shields.io/github/v/release/LvienOeria/dsh-session-find-bar?style=flat-square&color=4c6ef5&label=release)](https://github.com/LvienOeria/dsh-session-find-bar/releases)
[![License](https://img.shields.io/github/license/LvienOeria/dsh-session-find-bar?style=flat-square&color=4c6ef5)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.2-4c6ef5?style=flat-square)](#compatibility)

[中文](./README.md)

A minimal **Ctrl+F find bar for the conversation you are reading in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH)**. It searches the current session through DSH's local full-text index — no model calls, no external network requests, no extra tokens.

## Install with DSH (copy this to your DSH agent)

Copy the prompt below into a DSH conversation. DSH will install the plugin from GitHub and report back:

```text
Please install the DSH plugin dsh-session-find-bar — a minimal Ctrl+F find bar for the current conversation that searches only user prompts and assistant replies.
Repository: https://github.com/LvienOeria/dsh-session-find-bar (the repository root is a complete DSH bundle: no runtime dependencies, no build step; install from the default main branch).
1. Install it from that GitHub address with your plugin manager, or run: dsh plugin --profile <your profile> add github:LvienOeria/dsh-session-find-bar
2. Make sure the bundle is enabled (title: "Session find bar" / 会话内查找); restart DSH or refresh the page if it does not hot-reload.
3. Tell me the result and how to use it (Ctrl+F or the search icon in the session header). If it fails, include the error message.
```

Prefer a Chinese prompt? Use the one in [README.md](./README.md#用-dsh-帮你安装推荐). Manual steps are under [Installation](#installation).

## Why

DSH's desktop shell has no browser-style find bar for the conversation, and `Ctrl+F` only means "find in file" inside code viewers. This plugin brings the missing gesture back in the smallest form that works.

## Usage

| Action | Result |
|---|---|
| `Ctrl+F` (macOS `Cmd+F`) | Open the find bar and focus its input. Pressing it again while the bar is open selects the current text. |
| Type a query | After a short debounce, the current session is searched through the local index. It starts at the newest match in the returned page (usually near the bottom you are reading), scrolls it into view, and highlights the query terms. |
| `Enter` / `Shift+Enter` | Jump to the next / previous match, wrapping around. |
| `Esc` | Close the bar, clear highlights, and return focus. |
| Search icon in the session header | Same as `Ctrl+F`, for discoverability. |
| Drag the grip on the bar's left edge | Move the bar anywhere inside the window. The position is remembered across openings and reloads. |
| Double-click the grip | Return the bar to its default top-right anchor below the conversation header. |

The bar shows `current / total` counting matching **places**: each user prompt is one place, and all assistant reply text inside one turn is one place. An assistant turn can contain several assistant messages (intermediate narration between tool calls plus the final answer) that the Chat renders as one continuous answer; they count once, and every occurrence of the query across them is highlighted together. A trailing `+` appears only when a safety ceiling (5,000 matches or 600 index pages for one query) is reached.

The bar is a translucent frosted-glass capsule with a soft shadow and no hard outlines or flash borders. It uses DSH theme tokens (so it follows the DSH light/dark theme, which follows the system by default), and adds a platform blur/saturation backdrop filter where supported.

## What is searched

The bar asks DSH's local session full-text index (`ctx.sessionSearch.searchSession`) for matches in the **current session only**, restricted to the text the conversation actually shows:

- user prompts,
- assistant replies.

**Not searched:** assistant thinking, tool calls and tool results, and session titles. Thinking and tool activity live in collapsed or summarized cards with no guaranteed visible text to highlight (and titles have no conversation position to scroll to), so the find bar deliberately searches only the visible question-and-answer text.

Nothing is sent to a model or to an external network: the browser calls two read-only Host methods, `sessionFind/search` and `sessionFind/locate`, over DSH's own Remote channel. The Host only reads the local search index and the local session log.

**Highlights cover only visible message text, in the right place.** A result is a visible place: one user prompt, or one turn's assistant answer text. A single assistant turn can emit several assistant messages (intermediate narration between tool calls and the final answer); the Chat renders them as one continuous answer, so they are grouped as one hit and every matching occurrence across those blocks is highlighted together. Each indexed event is mapped to its own DOM block by exact node key — an assistant message by its `(turn, step)` key, a prompt by its message id — so the group never drifts onto a neighbouring reply. Within those blocks, only the rendered prompt/answer text is highlighted: reasoning rows (the “Thinking…” preview and its expanded body), context-injection rows, and tool rows are explicitly excluded, so a query that also appears in the model's thinking is never marked there.

## Behavior and limits

- **Local index required.** If the deployment has no enabled `sessionSearch` service, the bar reports that the local index is unavailable instead of falling back to a slower scan.
- **All matches, not just one page.** The provider caps one query page at its configured `maxLimit` (100 by default). The plugin transparently requests more pages by splitting the event-sequence range wherever a page reports more, so the count covers every match the local index holds and every match is navigable. Results are ordered by conversation position. Safety ceilings of 5,000 matches (and 600 index pages) per query prevent pathological queries from freezing the UI; only then does a `+` mark truncation.
- **Older history loads on demand.** Jumping to an old match asks the conversation to page history through that event (`loadThrough`); a long session can take a moment. Only content the conversation actually renders can be scrolled to — a match in history hidden from the transcript (for example, replaced content) reports that it could not be located.
- **Chat view only.** The binding works while the main panel shows a conversation. The session header is shared by conversation views, but only the Chat view has rendered message blocks to scroll to: on Trajectory or another view the bar says that find is available only in the chat view and returns no matches. `Ctrl+F` inside a code viewer stays with the code viewer's own find; while a dialog or menu is open the shortcut does nothing.
- **Folded assistant content is revealed best-effort.** The plugin expands `hidden="until-found"` ancestors of a target block before scrolling, so a match in a folded assistant block can still be shown; how much is visible depends on DSH's own display modes.

## Installation

> **Recommended:** copy the prompt from [Install with DSH](#install-with-dsh-copy-this-to-your-dsh-agent) and let your DSH agent do the steps below. The manual ways are here for reference.

**From GitHub (current):** install this repository as a profile bundle, for example with the DSH CLI:

```sh
dsh plugin --profile desktop add github:LvienOeria/dsh-session-find-bar
```

or, in **Plugins → Add plugin**, use the repository address `https://github.com/LvienOeria/dsh-session-find-bar` (or its `/tarball/main` URL). Restart DSH if your setup does not hot-reload a newly added bundle.

From a local checkout, use **Plugins → Add plugin** with the absolute path of this directory.

Once the package is published to npm, the plugin manager entry `dsh-session-find-bar` (and `dsh plugin --profile desktop add dsh-session-find-bar`) becomes available too. The plugin has no runtime dependencies and no build step.

The source lives at <https://github.com/LvienOeria/dsh-session-find-bar>; repository layout: `index.js` (Host Remote), `client.js` (browser bundle), `cordis.patch.yml` (bundle row), `locale/`, `icon.svg`, `README*.md`.

## Compatibility

- DSH `^0.4.0-rc.2` (declared in `engines.dsh`), Desktop and Web.
- No third-party runtime dependencies. Ships as plain JavaScript: `index.js` (Host Remote) and `client.js` (browser bundle).

## Privacy

All search and event reads stay on the Host that already stores your sessions. The plugin does not create accounts, telemetry, or remote requests.

## License

MIT — see [LICENSE](./LICENSE).
