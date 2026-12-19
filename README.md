<img src="plugin/assets/logo.svg" width="72" align="right" alt="Antigravity Conversation Manager Logo" />

# Antigravity Conversation Manager

An MCP App plugin for **Google Antigravity** to inspect, organize, migrate, back up, and clean Antigravity projects, conversations, transcripts, skill junctions, and heavy workspace artifacts — with an interactive webview UI inside Antigravity and structured tools for the agent.

> **Repository:** <https://github.com/michaelniotis/antigravity-conversation-manager>  
> **Latest Release:** [`v1.5.1`](https://github.com/michaelniotis/antigravity-conversation-manager/releases/tag/v1.5.1) &bull; [**Download `conversation-manager-bundle.zip`**](https://github.com/michaelniotis/antigravity-conversation-manager/releases/download/v1.5.1/conversation-manager-bundle.zip)  
> **Author:** [Michael Niotis](https://github.com/michaelniotis) &bull; **License:** [GNU GPLv3](LICENSE)

---
<img width="1514" height="893" alt="image" src="https://github.com/user-attachments/assets/cd9aa27d-d76e-4467-9d1a-391418f25e14" />


## Core Capabilities

- **Storage Dashboard & Disk Analytics**
  - Scans Antigravity directories under `~/.gemini` (`brain/`, `recordings/`, `conversations/`, `annotations/`, `antigravity-cli/`, custom tracked directories) and host drives to identify storage hogs and largest conversations.
- **Project & Conversation Management (Multi-DB SQLite + Binary Protobuf)**
  - Lists and merges GUI (`antigravity`), CLI (`antigravity-cli`), unregistered workspace folders, and orphan `brain/` directories.
  - **Multi-Folder Project Support (`v1.5.1`)**: Displays all folders configured per Antigravity project (`projectResources.resources[]`) with `+N` sidebar indicators, inline **+ Add Folder** / **Unlink (`×`)** (non-destructive) / **Set Primary** management, per-folder rename & migration pickers, multi-root **Folder Trees**, all-folder **Backup Project** (`workspaces/`), and all-folder rule/skill collection in **Export for LLM**.
  - Losslessly moves or rebinds conversations across projects (including from `Outside of Project`) by updating `project_id`, `workspace_uris`, binary `raw_summary` blobs across both GUI and CLI `conversation_summaries.db`, and per-conversation `trajectory_metadata_blob` inside `conversations/<uuid>.db` with transactional WAL checkpoints (`PRAGMA wal_checkpoint(TRUNCATE)`) and rotated `.bak-*` backups.
  - Supports **Fork as New Chat**, batch/bulk moves, bulk deletions with confirmation phrases (`DELETE <N>`), title/tag editing, pinning, archiving, and opening live Antigravity sidebar actions when available.
- **Clean Garbage Engine (`clean_garbage`)**
  - Detects and purges `0 B` dead subagent/ghost stubs from SQLite and `~/.gemini/antigravity/agyhub_summaries_proto.pb`, stale `presence/*.lock` files, rotated `.db.bak-*` snapshots beyond the newest `3`, and (optionally) orphan `brain/` folders.
  - Hides `0 B` stub entries from default conversation lists behind a **Show Garbage** toggle.
- **Project Folder Migration & Compressed Backups**
  - Migrates entire project workspace folders cleanly (including cross-drive copies with read-only attribute handling), optionally leaves a junction (`leave_junction`) or deletes source (`delete_source`), or rebinds an existing project JSON when a folder moved manually.
  - Creates inspectable `.zip` and `.tar.gz` backups for individual conversations or entire projects and supports restore/deletion from backup history.
- **Skill Vault & Heavy Artifact Offloading**
  - Links/unlinks skills between a configurable Skill Vault root and global/workspace `.gemini/skills` directories via Windows NTFS junctions (`mklink /J`) while protecting local non-junction skills.
  - Archives oversized media/artifact folders from `brain/` or `recordings/` into the Skill Vault with SHA checksum tracking and one-click restore.
- **Universal Export for LLM (`export_for_llm`)**
  - Export any live Antigravity **Project**, **Conversation**, **Bulk Selection**, or **Backup Archive** (`.zip` / `.tar.gz`) into clean, vendor-neutral files consumable by any third-party LLM (ChatGPT, Claude, Gemini, NotebookLM, local models, etc.).
  - **3 Simple Output Formats** + optional **`.zip`** packaging:
    - **Single Markdown (`.md`)** *(default)* — one portable file ready for 1-file upload or paste.
    - **Flat Folder (`.md` files)** — numbered top-level Markdown files ready for multi-file upload.
    - **Structured JSON (`.json`)** — clean machine-readable JSON (`antigravity-llm-export/v1`) containing metadata, turns, brain artifacts, and project rules/skills.
  - **4 Content Toggles**: Generic LLM Handoff Header (on), Brain Plans & Artifacts with cleaned `file:///` links (on), Project Rules & Skills stripped of vendor frontmatter (on), and Tool Call Summaries (off by default for clean Q&A).
  - **Mandatory 2-Step Dry-Run Preview**: Preview planned files, sizes, counts, and approximate token estimate before writing to a user-chosen destination folder, with post-export **Open File**, **Copy to Clipboard**, and **Reveal Folder** actions.
- **Offline Transcript Preview**
  - Reads and searches paginated `transcript.jsonl` steps and opens referenced artifacts inside Antigravity.

---

## Interface Modes & Built-In XM Chiptune Player

- **Commodore Amiga Edition (Default)** & **Original View**
  - Launches in a **Commodore Amiga Edition** demo-menu layout featuring a cyan-beveled navigation rail, procedural cobalt starfield hero with wavy sinusoidal scroller & 3D spinning warrior medallion, and optional CRT scanlines (`C`).
  - Switch instantly back and forth between **Commodore Amiga Edition** and clean **Original View** anytime via the left rail (**View: Original**), the header button, the **Config** tab, or hotkey `V` (persisted in `localStorage`).
- **Built-In Cassette Deck & XM Music Player (`imploder.xm`)**
  - Embedded zero-dependency FastTracker II Web Audio engine (`src/app/audio/xmParser.ts`, `xmPlayer.ts`) with an animated SVG **Cassette Tape Deck** (`IMPLODER.XM C-60`) and 10-channel copper VU meter.
  - Supports **Play/Pause** (`M`), **Rewind `<< REW` / Fast Forward `FF >>`** (`[` / `]` or hold-to-scrub across patterns `01..64`), **3-State Repeat (`SONG` / `PAT` / `OFF`)** (`R`), and persistent Volume control.

### Keyboard Shortcuts (Amiga Mode)

| Key | Action |
| :--- | :--- |
| `↑` / `↓` | Navigate main views |
| `G` | Open **Clean Garbage** modal |
| `C` | Toggle CRT scanline overlay |
| `M` | Play / Pause `imploder.xm` |
| `[` / `]` | Rewind / Fast Forward pattern order |
| `R` | Cycle Repeat (`SONG` / `PAT` / `OFF`) |
| `V` | Switch between **Commodore Amiga Edition** and **Original View** |
| `F5` | Sync / refresh storage & projects |

---

## Installation

### Option A: Quick Install from GitHub Release (No Build Required)

1. Verify **Node.js `22.5+`** is installed on your machine and available on `PATH` (required for built-in `node:sqlite`).
2. Download **`conversation-manager-bundle.zip`** directly from the [Latest Release (`v1.5.1`)](https://github.com/michaelniotis/antigravity-conversation-manager/releases/download/v1.5.1/conversation-manager-bundle.zip) (or the [v1.5.1 Release page](https://github.com/michaelniotis/antigravity-conversation-manager/releases/tag/v1.5.1)).
   - The portable zip contains just **4 self-contained files** (`plugin.json`, `mcp_config.json`, `server.mjs` with all dependencies & gzipped UI embedded, and `assets/logo.svg`). No `npm install` or `node_modules` is required.
3. Extract directly into your Antigravity global plugins directory (`plugin.json` must sit directly inside `conversation-manager/`, not nested in an extra folder):

   **Windows (PowerShell):**
   ```powershell
   $dest = "$env:USERPROFILE\.gemini\config\plugins\conversation-manager"
   New-Item -ItemType Directory -Force -Path $dest | Out-Null
   tar -xf "conversation-manager-bundle.zip" -C $dest
   ```

   **macOS / Linux:**
   ```bash
   mkdir -p ~/.gemini/config/plugins/conversation-manager
   unzip -o conversation-manager-bundle.zip -d ~/.gemini/config/plugins/conversation-manager
   ```

4. Restart **Antigravity** (or reload plugins in **Customizations -> Plugins**).

### Option B: Build & Deploy from Source

```bash
git clone https://github.com/michaelniotis/antigravity-conversation-manager.git
cd antigravity-conversation-manager
npm install
npm run deploy
```

- `npm run deploy` compiles the UI (`vite` single-file build) and server (`esbuild` minified `dist/server.mjs` embedding the gzipped UI), then writes the 4 plugin files cleanly to `~/.gemini/config/plugins/conversation-manager`.
- `npm run package` additionally outputs a distributable zip archive at `dist/conversation-manager-bundle.zip`.

---

## First-Run Configuration

Open **Conversation Manager** inside Antigravity and go to the **Config** tab to verify or customize:

- **Vault Root** — storage root for linked skills and archived artifacts (auto-detected defaults such as `D:\AntigravityVault` or `~/AntigravityVault`).
- **Projects Root** — base directory used when creating, scanning unregistered folders, or migrating workspace folders.
- **Backup Root** — destination directory for `.zip` and `.tar.gz` conversation/project backups.
- **Custom Tracked Directories** — extra storage, archive, backup, or workspace paths included in dashboard metrics.
- **Session LS Override** *(optional)* — temporary runtime `ANTIGRAVITY_LS_ADDRESS` & CSRF override for triggering live Language Server sidebar refreshes; all core SQLite, protobuf, backup, transcript, junction, and garbage cleanup features work fully offline.

Plugin state is persisted separately in `${PLUGIN_DATA}` (`--data-dir=${PLUGIN_DATA}` passed by `mcp_config.json`).

---

## MCP Tools Reference

### Model & App Tools

| Tool | Purpose |
| :--- | :--- |
| `open_storage_manager` | Open the interactive Conversation Manager UI focused on a chosen tab/project/conversation |
| `scan_storage_overview` | Return full `~/.gemini` storage metrics, directory breakdown, drive space, and garbage report |
| `list_projects_conversations` | List projects, unregistered workspace folders, conversations, and orphan `brain/` directories |
| `link_vault_skill` | Link or unlink a Vault skill to global or workspace `.gemini/skills` via junction |
| `archive_artifacts` | Archive heavy conversation artifacts to the Vault or restore archived artifacts |
| `create_project` | Create a workspace folder (optional) and register a new project in `~/.gemini/config/projects/` |
| `move_conversation_to_project` | Rebind a conversation across SQLite DBs + protobuf `raw_summary` & trajectory DBs (or fork docs) |
| `migrate_project_folder` | Relocate a project folder on disk and update project/SQLite references intact |
| `backup_storage_item` | Create a `.zip` or `.tar.gz` backup archive of a conversation or project |
| `rename_update_project` | Rename a project and optionally rebind/migrate its workspace folder path |
| `clean_garbage` | Scan (`dryRun`) or purge dead `0 B` stubs across SQLite + `agyhub_summaries_proto.pb`, dead locks, stale backups, and optional orphans |
| `sync_project_artifacts` | Organize reflected `.artifacts/{brain,exports,backups}` folders with live NTFS junctions inside each registered project |
| `repair_legacy_links` | Losslessly rewrite legacy workspace paths across chat step protobuf DBs, `brain/*.md` artifacts, transcripts, workspace files, and global skills |
| `export_for_llm` | Export a project, conversation, bulk selection, or backup archive into universal Single Markdown (`.md`), Flat Folder (`.md`), or Structured JSON (`.json`) (optionally `.zip`) for any 3rd-party LLM |

### App-Only UI Tools
Used internally by the embedded React frontend over the `@modelcontextprotocol/ext-apps` bridge: `app_refresh_all`, `app_preview_transcript`, `app_manage_conversation`, `app_bulk_conversations`, `app_set_vault_config`, `app_manage_config`, `app_manage_backups`, `app_delete_project`, `app_manage_vault_skills`, `app_scan_artifacts`, and `app_open_export_path`.

---

## Architecture

```text
antigravity-conversation-manager/
├── plugin/
│   ├── plugin.json             # Plugin manifest & suggested prompts
│   ├── mcp_config.json         # Launches node ${PLUGIN_ROOT}/server.mjs --data-dir=${PLUGIN_DATA}
│   └── assets/logo.svg         # Plugin icon
├── src/
│   ├── shared/types.ts         # Shared DTOs across server & UI
│   ├── server/
│   │   ├── server.ts           # MCP server, tool registration, embedded app.html delivery
│   │   ├── paths.ts            # ~/.gemini path resolution, backup rotation & cross-platform helpers
│   │   ├── protoPatch.ts       # Binary protobuf rewriter & agyhub_summaries_proto.pb pruner
│   │   ├── state.ts            # Plugin config & manifest store
│   │   ├── lsClient.ts         # Optional Antigravity Language Server Connect RPC client
│   │   └── services/           # Projects/conversations, Vault junctions, artifacts, migrator, backups
│   └── app/                    # React 19 + TypeScript single-file webview frontend
│       ├── assets/             # Offline warrior medallion & embedded imploder.xm track
│       ├── audio/              # Pure-TS XM parser (xmParser.ts) & Web Audio engine (xmPlayer.ts)
│       └── components/         # Amiga launcher rail, hero canvas, cassette deck, and tab views
├── scripts/
│   ├── build-server.mjs        # Bundles server + embeds gzipped dist/index.html into dist/server.mjs
│   └── deploy.mjs              # Deploys flat 4-file plugin & optionally zips dist/conversation-manager-bundle.zip
└── tests/
    ├── storageManager.test.ts  # Vitest unit & stdio MCP integration suite
    └── llmExporter.test.ts     # Universal Export for LLM unit & integration suite
```

---

## Development & Testing

```bash
npm run typecheck   # Type-check client & server TypeScript projects
npm test            # Run Vitest unit & stdio MCP integration suite
npm run build       # Build single-file UI + server.mjs
npm run deploy      # Build and deploy plugin locally to ~/.gemini/config/plugins/conversation-manager
npm run package     # Build, deploy, and package dist/conversation-manager-bundle.zip
```

---

## License

Licensed under the [GNU General Public License v3.0 (GPLv3)](LICENSE).
