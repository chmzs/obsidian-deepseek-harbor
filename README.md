# DeepSeek Harbor

**A native Obsidian sidebar for [DeepSeek-Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) — streaming agent chat, tool execution, wikilinks, and vault files right beside your notes.**

[![GitHub release](https://img.shields.io/github/v/release/chmzs/obsidian-deepseek-harbor)](https://github.com/chmzs/obsidian-deepseek-harbor/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Obsidian](https://img.shields.io/badge/Obsidian-%E2%89%A51.7.2-purple)](https://obsidian.md)
[![Desktop only](https://img.shields.io/badge/platform-desktop-lightgrey)]()
[![Obsidian Community](https://img.shields.io/badge/Obsidian%20Community-View%20plugin-7c6ce7?logo=obsidian&logoColor=white)](https://community.obsidian.md/plugins/deepseek-harbor)
[中文说明](./README.zh.md)

**[View DeepSeek Harbor on Obsidian Community →](https://community.obsidian.md/plugins/deepseek-harbor)**

![DeepSeek Harbor — a native DeepSeek-Harness sidebar for Obsidian](docs/assets/promo-hero.png)

DeepSeek Harbor embeds your local DeepSeek-Harness (DSH) agent into an Obsidian sidebar without an iframe or a browser. It talks directly to the local DSH service with an Obsidian-native UI, so your vault theme, wikilinks, notes, and attachments stay part of the conversation.

> **Privacy:** the plugin connects only to the DSH instance you configure (local desktop app, local `dsh web`, or your own HTTPS server). It does not send data to any third-party service.

## Screenshots

![DeepSeek Harbor feature overview](docs/assets/promo-features.png)

![DeepSeek Harbor connection modes and composer controls](docs/assets/promo-connections.png)

## Features

### Native chat experience
- Sidebar panel in the right split; open a new split each time if you prefer.
- Streaming replies, multi-step turns, collapsible (lazily rendered) reasoning, grouped tool activity cards, turn dividers, session forks, and a scroll-to-bottom button.
- Markdown rendering with syntax-highlighted code blocks, tables, quotes, images, and `dsh-ui` cards (callouts, tabs, mermaid flowcharts, plot cards).
- Session outline (table of contents) for jumping between user messages and turns.

### Models, permissions, and modes
- Searchable model picker driven by the live DSH model catalog.
- Reasoning-effort selector shown only when the current model supports reasoning levels.
- Per-session permission presets (read-only / workspace-write / full access / auto) with the real value stored per session.
- Queue / steer send modes, queued-message strip, live activity bar, and stop generation.
- Composer status line: turns, steps, tok/s, cache hit rate, total input, output, and context usage.

### Sessions and workspaces
- Create, browse, rename inline, fork, archive, and switch sessions.
- Workspace matching against your vault path; workspace switcher and session search.
- Imported timeline (task tree / progress reports) and session export to Markdown in your vault.
- Inline approval and user-question cards, including questions that continue after timeout.
- Failed turns show an error block with the server message instead of disappearing.

### Obsidian vault integration
- Clickable `[[wikilinks]]` in chat (unresolved links are marked in amber with a dashed underline).
- Right-click selected chat text to quote it into the composer; right-click a note-editor selection to insert a metadata-only note reference (file + line:column + character count) so DSH can read the source file itself.
- `@` note/file completion and `/` command palette in the composer.
- Send images and files as DSH attachments; paste images from the clipboard.
- Copy answer / copy message actions and code-block copy buttons.

### Connection and service management
- Instance modes: **Auto**, **Desktop app**, **Legacy dsh web**, or **Custom HTTPS server**.
- Runtime discovery of the desktop app's dynamic port (DSH 0.2.1+).
- Optional automatic startup of a local `dsh web` service with hidden console on Windows.
- Custom HTTPS with private CA PEM support; strict certificate verification.
- v012 cookie authentication minted from DSH credentials, with an explicit fallback token; startup readiness polling covers DSH's authentication-provider warm-up window.
- Restart / stop / diagnose actions and a connection diagnostics overlay.

## Requirements

- Obsidian **desktop** ≥ 1.7.2 (this plugin uses Node.js APIs and is desktop-only).
- A working local DeepSeek-Harness installation and model/provider configuration. The plugin is a client only — it does **not** ship the DSH engine or API keys.
- Supported DSH setups: desktop app (auto-discovered), local `dsh web`, or a reachable HTTPS DSH server.

## Installation

### From Obsidian Community Plugins
Once listed in the community directory: open **Settings → Community plugins → Browse**, search for **DeepSeek Harbor**, install, and enable it. Until then use BRAT or manual installation below.

### With BRAT
1. Install the **BRAT** plugin.
2. In BRAT: **Add a beta plugin** and enter:
   ```
   https://github.com/chmzs/obsidian-deepseek-harbor
   ```
3. Enable **DeepSeek Harbor** in Community plugins.

### Manual installation
1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/chmzs/obsidian-deepseek-harbor/releases/latest).
2. Create the folder `{your vault}/.obsidian/plugins/deepseek-harbor/` and place all three files inside.
3. Reload Obsidian (or toggle the plugin in Settings → Community plugins) and enable **DeepSeek Harbor**.

## Usage

1. Click the **whale ribbon icon** or run `Open panel` (打开面板) from the command palette. The panel opens in the right sidebar.
2. Make sure DSH is running. With the default **Auto** instance mode the plugin finds the running desktop app, or uses your configured `dsh web` port; you can also click **Start DSH / Reconnect / Diagnose DSH** on the panel overlay.
3. Type a message and press `Enter` to send (`Shift+Enter` for a newline). Use the gear in the panel or Settings → DeepSeek Harbor to configure the server URL, CA path, startup command, or instance mode.
4. Bottom controls: send mode (queue/steer), model picker, reasoning effort when available, permission preset for the current session, and **Quote** to attach the active selection/note.
5. Select text in a note and run `Send current note to DSH`, or right-click selected text → `Quote to DSH composer`.

### If the panel cannot connect
- Set **Instance** to `Auto` and click **Diagnose DSH** on the overlay. The diagnosis lists discovered desktop ports, probed candidates, and HTTP status codes.
- For a custom HTTPS server, set **Server URL** and **CA certificate PEM path** (root CA only, e.g. `rootCA.pem`). The plugin verifies certificates strictly and never disables TLS verification.
- Leave **Startup command** empty for auto-detection; if you provide one, `{port}` is replaced with the active port.

## Settings

| Group | Setting | Notes |
|---|---|---|
| Common | DSH installation status | Checks for a local DSH install; optional one-click clone/install. |
| Common | Instance | `Auto` (default), `Desktop app`, or `Legacy dsh web`. |
| Common | Legacy dsh web port | Used only in Legacy mode. |
| Common | Open desktop app when missing | Attempts to launch the desktop app once and waits for its port. |
| Common | Auto start | Legacy mode only: start the configured command when the port is closed. |
| Common | Send mode | `queue` or `steer`. |
| Common | Selection button / auto-open panel | Interaction toggles. |
| Common | Server URL / CA PEM path | Optional custom HTTPS server and private root CA. |
| Common | Export folder | Vault-relative folder for exported session Markdown. |
| Quick actions | Open in browser / Restart DSH / Stop DSH | Local service actions; desktop app is never killed. |
| Advanced | Startup command / vault path / install dir / timeouts / token | Usually auto-detected; visible for troubleshooting. |

## Permissions and local data

DeepSeek Harbor is a desktop integration plugin. Obsidian's automated review reports the following capabilities; they are expected by design and explained here for transparency:

- **Local filesystem (`fs`)** — reads DSH credentials/logs in `~/.dsh` and DSH installation paths; writes only plugin settings, optional exports in your vault, and the optional DSH Web wikilink profile plugin files.
- **Subprocesses (`child_process`)** — starts/restarts a local `dsh web` or desktop app only when you enable auto-start or click a service action; can stop a local DSH process on explicit request.
- **System info** — reads the home directory, local app paths, and local network interfaces to detect a running DSH instance and determine whether a custom server is local.
- **Vault scanning** — enumerates vault files only for `@` note completion and wikilink resolution.
- **Clipboard** — copies answers/code and supports pasting images when you invoke those actions.
- **No dynamic code evaluation** — `plot` card expressions are parsed by a small built-in whitelist parser, not `eval` or `new Function`.

## Development and regression tests

This repository has no build step: `main.js` is the source (CommonJS) and `styles.css` is the stylesheet.

```bash
node --check main.js
for s in fold view render question fence model stats perm instance startup transport link workspace feature; do node scripts/${s}-regress.mjs; done
node scripts/args-audit.mjs
```

Live regressions (require a running DSH): `auth-regress.mjs`, `wsgroup-regress.mjs`, `execute-regress.mjs`. See [AGENTS.md](./AGENTS.md) for architecture constraints and regression notes.

## License

[MIT](./LICENSE). DeepSeek, DeepSeek-Harness and Obsidian are trademarks of their respective owners.
