# AI Wrapped

**How much time did you spend with your agents this year?** Get a local recap of your sessions, prompts, tokens, favorite tools and subagents. Save a 1990s desktop portrait to share. The light bulb has one suggestion for next year.

![AI Wrapped window with example numbers](preview.png)

## Try it

Use Node.js 24 and npm. [Browse the source](https://github.com/ai-beavers/ai-wrapped/tree/v0.1.5) or download the [preview source](https://github.com/ai-beavers/ai-wrapped/archive/refs/tags/v0.1.5.zip), extract it and open a terminal in the project folder.

```sh
npm ci
npm run demo
```

The demo uses fictional numbers and never opens AI history. Close it and run `npm start` for your own recap. Click **Generate my Wrapped** to process local records from this calendar year. In January it shows the year that just ended. Use **View → Connections** to see which apps contributed data and where records are missing. Click an app name for monthly prompts, its longest streak and available token details. **Save As...** lets you preview a portrait before choosing where to save the PNG.

## What stays on your computer

The app works offline after installation. No account, telemetry, upload or stored history. It reads supported records that can contain conversations. The default pass uses structured events for statistics and skips prose analysis. **Analyze locally** opts into local text processing for that run. It counts words and matches a fixed list of phrases, such as “great question”, once per reply.

The desktop window can show custom skill names matched to folder names under `.claude/skills`, `.agents/skills` or `.codex/skills`. It never opens skill files. Custom names are hidden in the share preview, exported image and CLI. Review the numbers before sharing. The app does not search browser profiles, download cloud history, or ask for API keys.

| Source | Local records checked under your home folder |
| --- | --- |
| Claude Code | `.claude/projects`, `.claude/history.jsonl` and `.claude/stats-cache.json` |
| Codex | `.codex/sessions` and `.codex/archived_sessions` (JSONL and Zstandard) |
| Hermes | `.hermes/state.db` |
| OpenClaw | `.openclaw/agents` |
| Grok Bot | No verified personal history reader yet. Excluded from totals. |

**Claude Code** skips system notifications and standalone SDK inputs when counting prompts. For missing sessions, [typed history](https://code.claude.com/docs/en/claude-directory) supplies dates and prompts, including commands. Each session and timestamp pair counts once.

- **Daily tokens** shows saved responses, the last seven days and the busiest recorded day. Tokens include SDK runs, subagents and [cache reads and writes](https://platform.claude.com/docs/en/build-with-claude/prompt-caching). Duplicate responses count once.
- **Earlier days** uses Claude’s summary only when its model totals reconcile, all dates fall within this year and the summary ends before the first retained token day. Cache traffic without daily dates contributes only to the overall total.

**Codex** counts increases in cumulative token totals for main chats and shows how many days had increases. It skips automated runs and avoids counting the model’s copy of a prompt. Grok Bot shows [usage charts](https://docs.grok.com/grok-bot/settings-and-notifications), but no supported personal activity feed has been verified.

**Partial coverage** flags missing or unreadable records. Apps can cover different dates. Synced browser chats, deleted history and activity on other machines can be absent. Tool and skill rankings cover recognized calls only. Report gaps with synthetic examples. Please keep transcripts, usernames and private file paths out of issues.

## How we count

- **Sessions** start with your first prompt or after at least 30 minutes away. **Time with AI** adds gaps between prompts within each session, capped at five minutes per gap. One prompt alone adds no time.
- **AI usage by app** shows a count and percentage in each column. Prompts are shares of all recorded prompts. Tokens are shares of reported token usage, including reused context where reported. Prompt history can outlast token records. A short prompt can also send a long context repeatedly. Missing token data appears as N/A.
- **Longest streak** counts consecutive local calendar days with at least one prompt across all apps this year. Ties show the latest run.
- **Skills used** counts explicit Claude Skill calls, launch markers and structured Codex skill selections. The details button shows recorded counts per app. Plain text, installed skills and context reminders are never counted as launches.
- **Peak overlap** counts simultaneous subagent runs with recorded times. For Claude Code and Codex, activity spans consecutive observations up to five minutes apart. The details button shows timing coverage. A single event cannot establish an interval.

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
