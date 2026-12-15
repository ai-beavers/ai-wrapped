# AI Wrapped

**How much time did you spend with your agents this year?** Get a local recap of your sessions, prompts, tokens, favorite tools and subagents. Save a 1990s desktop portrait to share. The light bulb has one suggestion for next year.

![AI Wrapped window with example numbers](preview.png)

## Try it

Use Node.js 24 and npm. [Browse the source](https://github.com/ai-beavers/ai-wrapped/tree/v0.1.2) or download the [preview source](https://github.com/ai-beavers/ai-wrapped/archive/refs/tags/v0.1.2.zip), extract it and open a terminal in the project folder.

```sh
npm ci
npm run demo
```

The demo uses fictional numbers and never opens AI history. Close it and run `npm start` for your own recap. Click **Generate my Wrapped** to process local records from this calendar year. Use **View → Connections** to see which apps contributed prompts and which had missing or incomplete records. Click an app name to see monthly activity and available token details. **Save As...** lets you preview a portrait before choosing where to save the PNG.

## What stays on your computer

The app works offline after installation. No account, telemetry, upload or stored history. It reads supported records that can contain conversations. The default pass uses structured events for statistics and skips prose analysis. **Add word counts and AI slop** opts into local text processing for that run. It counts words and matches a fixed list of phrases, such as “great question”, once per reply.

Only aggregate numbers and predefined labels go to the window and the exported image. Review the numbers before sharing. The app does not search browser profiles, download cloud history, or ask for API keys.

| Source | Local records checked under your home folder |
| --- | --- |
| Claude Code | `.claude/projects` and `.claude/history.jsonl` |
| Codex | `.codex/sessions` and `.codex/archived_sessions` (JSONL and Zstandard) |
| Hermes | `.hermes/state.db` |
| OpenClaw | `.openclaw/agents` |
| Grok Bot | No verified personal history reader yet. Excluded from totals. |

Claude Code can remove old transcripts while keeping [typed input history](https://code.claude.com/docs/en/claude-directory). AI Wrapped uses retained transcripts first, skipping standalone SDK runs and system notifications. For missing sessions, it counts each unique session and timestamp in local history once. These entries can include commands. They supply dates and prompt counts only. **Partial coverage** means some details are missing. Token totals include [cache reads and writes](https://platform.claude.com/docs/en/build-with-claude/prompt-caching). Click **Claude Code** for the breakdown.

Codex works without a second sign-in. AI Wrapped recognizes both legacy message events and completed desktop items. It skips automated runs and avoids counting the model’s copy of a prompt. Grok Bot shows [usage charts](https://docs.grok.com/grok-bot/settings-and-notifications), but no supported personal activity feed has been verified.

A recap covers the supported records you still have on this device. Synced browser chats, deleted history and activity on other machines can be absent. Tool and skill rankings cover recognized calls only. Report gaps with synthetic examples. Please keep transcripts, usernames and private file paths out of issues.

## How we count

- **Sessions** start with a human prompt after at least 30 minutes of inactivity across the included apps. Returning to an old chat can start a new session.
- **Time with AI** adds gaps between human prompts within each session, capped at five minutes per gap. One prompt alone adds no time. A bot running overnight adds no time on its own.
- **Most-used app** ranks by human prompts. Token totals come from recorded usage. Missing usage is unavailable.
- **Active days** count distinct days with a prompt in the local time zone.

## Run from an agent

After `npm run build`, run `node dist/cli.js` for the same aggregate report in JSON. Only pass `--words` when the user requests text analysis. The command needs no API key. Giving an online agent the result can share those aggregate numbers with its provider.

## Development

| Command | Purpose |
| --- | --- |
| `npm test` | Compile and test the readers with synthetic data |
| `npm run smoke` | Exercise the Electron window and PNG export with isolated fixtures |
| `npm run package` | Create a desktop build for the current system in `artifacts/` |

The first build targets Apple silicon Macs. The interface uses plain HTML, CSS and TypeScript. Electron serves local assets to a sandboxed window. A worker reads records and calculates the same statistics as the CLI. Keep new formats in the readers and test with invented records.

[MIT](LICENSE) · AI BEAVERS
