# Instructions for AI agents

If the user asks you to check or use their AutomiQ WhatsApp setup, follow [skills/automiq-whatsapp/SKILL.md](skills/automiq-whatsapp/SKILL.md).

The short version:

1. Check that `AUTOMIQ_API_KEY` is set without printing it. Never create, reveal or log keys.
2. Start read-only (`automiq account`, `automiq numbers`).
3. Ask the user before every send, and never send to a recipient they did not give you.
4. Stop on a 403 or 429 and tell the user. Do not retry or look for another way.

## Working on this repository

- TypeScript, Node 20 or newer, npm workspaces. Run `npm run build`, `npm run lint` and `npm test` before a commit.
- English only. No em dashes. Use "AutomiQ" only.
- Never put a real key in code, tests or docs. Tests use a fake key that starts with `amq_live_`.
