# Prompt: Change what automations can do

Automations are described in `.context/features/automation.md`. A new setting touches, in order:

1. `packages/shared/src/api/automations.ts`: the contract (`AutomationInput`).
2. The database, if it needs a column: see `.context/prompts/modify-database.md`.
3. `apps/isekai-backend/src/lib/automation-service.ts` and `automation-input.ts`: checking and saving.
   Saving keeps the rule rows of times that did not change.
4. `packages/shared/src/automation-text.ts`: the sentence, so that the page and agents say it.
5. If it changes what is taken or when: `automations/select-images.ts`, `next-runs.ts` and
   `forecast.ts`. The scheduler and the forecast must use the same code; a test compares them.
6. `apps/isekai-frontend/src/pages/automations/`: the field and the preview.
7. The MCP tools in `apps/isekai-backend/src/mcp/tools/automations.ts` and `docs/mcp.md`.

Use `toZoned()` and `fromZoned()` from `@isekai/shared/schedule` with `serverTimeZone()`, never the
browser's or the account's zone. Tests use a fixed clock and `Asia/Jakarta`.
