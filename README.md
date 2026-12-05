# WOP — Witnull's Obsidian Plugin

A modular, local-first productivity and writing suite for **Obsidian**. WOP bundles focused writing tools, workspace utilities, per-note encryption, and local LLM/VLM workflows into a single plugin where every feature can be enabled or disabled independently.

> **Desktop & Mobile**: Writing, formatting, navigation, and external-LLM translation work on both Desktop and Mobile. Desktop-only modules (**Assistant Dot**, **Insta Note**, **Transcribe**, **Per-Note Encrypt**, and local `llama-server` auto-management) are automatically disabled when not running on Obsidian Desktop.

<p align="center">
  <video src="https://github.com/user-attachments/assets/11f75496-a6d7-4508-b200-3bfdf293561d" width="640" height="480" controls></video>
</p>

---

## Overview

### Writing & Editing
- **Slash Commands** — Insert saved snippets via configurable trigger characters (e.g. `/`, `>`).
- **Variable Parser** — Replace typed shorthand patterns with symbols (e.g. `->` → `→`).
- **Template Commands** — Insert full note templates by filename using a trigger (default `!`).
- **Magic Wikilink** — Fuzzy note suggestions while typing, plus selection-to-note linking.
- **Text Format** — Right-click actions to normalize text, replace whitespace, and align blocks.
- **Code Executor** — Run tagged JavaScript code blocks interactively inside notes.

### Workspace & Navigation
- **Assistant Dot** — Always-on-top floating launcher accessible even when Obsidian is minimized.
- **Insta Note** — Compact floating popout window with folder breadcrumbs, quick search, and multi-tab session restore.
- **Folder Notes** — Notion-style notes attached to folders with bidirectional rename sync.
- **Auto Image Rename** — Automatically converts notes to folder notes on image paste/drop and renames attachments.
- **File Tree Coloring** — Configurable color gradients for folders and notes in the File Explorer.
- **Homepage** — Automatically opens a chosen start note when Obsidian launches.

### Local AI & Media
- **LLM Engine** — Centralized local `llama-server` configuration (GGUF, MTP, and optional `mmproj` vision projector) shared across AI features.
- **Transcribe** — Local video/audio transcription with dual-pane review, LLM highlights, VLM frame capture, and a multi-view structured summary.
- **Translate** — Right-click semantic translation (`EN` / `VI`) for selected text and embedded images.

### Security & Configuration
- **Per-Note Encrypt** — AES encryption for individual notes with password protection.
- **Unified Settings Backup** — Export and import all plugin settings in one JSON file.

---

## Feature Details

### Slash Commands
- Supports multiple single-character trigger groups (such as `/` and `>`).
- Enable or disable at the module, group, or individual command level.
- Search by command key or alias; supports multiline snippets and `{{date}}` (`YYYY-MM-DD`).

### Variable Parser
- Automatically replaces configured text patterns while typing.
- Matches longer, more specific rules first; each rule can be toggled individually.
- Default rules include `->` → `→`, `=>` → `⇒`, and `!=` → `≠`.

### Template Commands
- Trigger-based autocomplete (default `!`) over Markdown files in a configured templates folder (default `templates/`).
- Inserts the full template content at the cursor position.

### Magic Wikilink
- Fuzzy-searches vault note titles as you type.
- Defaults to `None` (keep plain text) so pressing `Enter` never inserts unintended links.
- Includes optional word-boundary auto-linking and a right-click **Create note from selection** action.

<p align="center">
  <img src="assets/wikilink.png" alt="Magic Wikilink suggestions" />
</p>

### Text Format
Available from the editor right-click menu for selected text (or when the cursor is inside an image embed):
- **Normalize text** — Unicode NFC normalization, `\r\n` cleanup, zero-width character removal, and whitespace collapsing.
- **Replace `\n` / `\t`** — Replace newlines and tabs with Space or any configurable delimiter (default `,`, `.`, `;`, `|`).
- **Replace spaces** — Replace spaces with any configurable delimiter.
- **Align blocks** — Wrap selected text or images in `left`, `center`, or `right` aligned HTML blocks.

### Code Executor
- Renders tagged JavaScript code blocks as interactive runnable cards directly inside notes.
- Supports inline `@inputs` parameters for quick interactive calculations and scripts.

```javascript
// @inputs: name=Guest, qty=1, note
const total = Number(inputs.qty || '0') * 2;
console.log('Name:', inputs.name);
console.log('Note:', inputs.note || '(empty)');
console.log('Total:', total);
```

<p align="center">
  <img src="assets/codeex.png" alt="Code Executor UI" />
</p>

### File Tree Coloring
- Colors folders and notes in Obsidian's File Explorer using configurable gradients.

<p align="center">
  <img src="assets/treeColoring.png" alt="File Tree Coloring" />
</p>

### Folder Notes
- Attaches a note to any folder using either `Folder/Folder.md` or `Folder/index.md` naming.
- Supports bidirectional rename sync between folders and their folder notes, optional explorer hiding, and click-to-open behavior.

### Auto Image Rename
- When an image is pasted or dropped into a note, automatically converts the note into a folder note (if it isn't one already) and renames the image using your configured naming pattern.
- Configurable alongside Folder Notes in **Settings → WOP → Folder note**.

### Homepage
- Automatically opens your configured homepage note on Obsidian startup.

### Assistant Dot
- A frameless, always-on-top floating launcher that stays accessible even when Obsidian is minimized.
- Provides quick access to Insta Note and live progress/status panels for background Transcribe jobs.

### Insta Note
- A compact floating popout workspace designed for fast note capture and browsing.
- Features folder-note-aware N-layer breadcrumbs, a popover quick search, a collapsible non-overlapping header bar, and independent headers per tab.
- Automatically saves and restores all open popout tabs (gracefully skipping deleted notes).

### LLM Engine
- Dedicated **Settings → WOP → LLM** tab for configuring a local `llama-server` (auto-managed on demand to free GPU VRAM between jobs, or connected to an external `llama-server` URL).
- Supports GGUF models, optional MTP speculative decoding, KV cache quantization, and an optional `mmproj` vision projector for image tasks.
- Dependent AI modules activate only when the LLM engine is configured.

### Transcribe
- Local video/audio transcription pipeline powered by `yt-dlp`, `ffmpeg`, `whisper-server`, and the shared `llama-server`.
- Opens a dual-pane review workspace pairing your synthesis note on the left with the interactive transcript on the right:
  - **Multi-view Summary card** at the top with **Abstract**, **Points** (with clickable `[MM:SS]` jump timestamps), and **Critique** (assumptions & challenges) tabs, plus `+ Insert` and on-demand generation.
  - **LLM sentence highlighting** and one-click `+ Quote to note`.
  - **Parallel VLM frame triage** (optional, requires `mmproj`) to capture and insert informative slides, diagrams, plots, or code frames.

### Translate
- Right-click selected text or an embedded image to translate into **English (EN)** or **Vietnamese (VI)** using the shared LLM/VLM engine.
- Focuses on semantic, natural phrasing rather than word-for-word translation.
- Replaces the selection with a clean collapsible HTML `<details>` dropdown containing the original content and translation.

### Per-Note Encrypt
- Encrypts and decrypts individual notes using AES with password protection and safe placeholder handling.

### Unified Settings Backup
- Export all WOP module settings into a single `wop-settings-backup.json` file or restore from a backup via **Settings → WOP**.

---

## Development & Installation

### Requirements
- **Node.js** 18+
- **npm**
- **Obsidian Desktop** (`minAppVersion`: `0.15.0`)

### Build from Source

```bash
npm install
npm run build
```

For watch mode during development:

```bash
npm run dev
```

Build artifacts (`main.js`, `manifest.json`, `styles.css`) are written to `./build` by default. To output directly into a vault's plugin directory, set `WOP_BUILD_DIR`:

```bash
# PowerShell
$env:WOP_BUILD_DIR = "C:\path\to\Vault\.obsidian\plugins\obsidian-wop"
npm run build
```

### Manual Installation
1. Copy `main.js`, `manifest.json`, and `styles.css` from `build/` into:
   ```text
   <Vault>/.obsidian/plugins/obsidian-wop/
   ```
2. Open Obsidian and enable **obsidian-wop** in **Settings → Community plugins** (toggle off and on again to reload after updates).

---

## Privacy & Local-First Design

- All vault operations, settings, and note encryption run **100% locally**.
- No telemetry or analytics are collected.
- Network requests occur only when you explicitly invoke features that require them (such as `yt-dlp` downloads in Transcribe or calls to your configured `whisper-server` / `llama-server` endpoints).
