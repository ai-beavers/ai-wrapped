import type { Report } from './stats.js'

export const sample: Report = {
  year: 2026, through: '2026-12-15', sessions: 1248, chats: 932,
  streak: { days: 42, start: '2026-09-10', end: '2026-10-21' },
  activeDays: 243, prompts: 14580, minutes: 486 * 60,
  apps: [
    {
      name: 'Claude Code', prompts: 7290, tokens: 86400000, historyPrompts: 1560, sdkPrompts: 245, skillCalls: 312,
      monthly: [375, 412, 500, 425, 570, 730, 746, 710, 770, 922, 740, 390],
      usage: { input: 4000000, output: 3400000, cacheRead: 64000000, cacheWrite: 15000000 }
    },
    {
      name: 'Codex', prompts: 4374, tokens: 62800000, skillCalls: 95,
      monthly: [215, 218, 285, 240, 359, 418, 415, 395, 448, 496, 576, 309]
    },
    {
      name: 'Hermes', prompts: 1896, tokens: 13000000,
      monthly: [0, 70, 105, 129, 160, 169, 180, 167, 210, 261, 274, 171]
    },
    {
      name: 'OpenClaw', prompts: 1020, tokens: 5200000,
      monthly: [0, 0, 45, 65, 84, 108, 130, 102, 125, 133, 145, 83]
    }
  ],
  tools: [{ name: 'Bash', count: 12840 }, { name: 'Read', count: 9416 }, { name: 'Edit', count: 4841 }],
  skills: [{ name: '/build', count: 184 }, { name: '/review', count: 127 }, { name: '/simplify', count: 96 }],
  subagents: 1836, orchestrators: 306, timedSubagents: 1742, peak: 14,
  words: { human: 162400, ai: 2598400, phrases: [{ name: 'You’re absolutely right', count: 214 }] },
  partial: []
}
