# CLAUDE.md

ApocaBot is a Discord bot for Powered by the Apocalypse (PbtA) tabletop games. It handles character
sheets, stat-aware dice rolls and move lookups for 10 games.

**Status: mid-rebuild.** v1 (discord.js v12, `!` prefix commands, MongoDB, Heroku) is being replaced
by v2 (slash commands on Cloudflare Workers and D1). [PLAN.md](PLAN.md) has the phases, the
checklist and the decision log. Read it before starting work, and update its checkboxes and
decision log as part of any change that completes or changes a plan item.

## Stack (v2)

- TypeScript on **Cloudflare Workers**. There is no gateway connection: Discord POSTs interactions
  to the Worker.
- **D1** (SQLite) for storage. Schema changes go in `migrations/` as new numbered files. Never edit
  a migration that has already been applied.
- **Game content in YAML** (`games/*.yaml`), validated by `schema/game.schema.ts` and compiled to
  `src/generated/games.ts` by `scripts/build-games.ts`. Don't edit `src/generated/` by hand.
- Vitest for tests, in the Workers runtime pool.

## Commands

The scaffold doesn't exist yet. Fill this in during Phase 1 and keep it accurate.

```
npm run dev            # wrangler dev (local Worker + local D1)
npm test               # vitest
npm run build:games    # validate and compile games/*.yaml
npm run register:dev   # register commands to the dev guild
npm run deploy         # wrangler deploy
```

## Architecture rules

- **Game text lives only in YAML.** Code must never contain move text. A game's YAML lists the
  feature modules it uses (e.g. `features: [hx]`); the modules live in `src/features/`.
- **Shared logic is written once.** Dice, stats, sheets, gear, notes and custom moves are
  game-agnostic and take their configuration from the game definition. If you're about to copy
  logic for a second game, make it a parameter instead.
- **No module-level mutable state.** Each Worker isolate serves many requests concurrently. All
  per-request state comes from the interaction or D1. v1's shared mutable state could save one
  channel's data into another, so don't recreate it.
- Verify the request signature before parsing anything else in the interaction.
- Use `crypto.getRandomValues` for dice, not `Math.random`.

## Discord constraints to design around

- Reply within **3 seconds**, or send a deferred response (type 5) and follow up.
- At most 100 global commands, 25 subcommands per group, 25 fixed choices per option and
  25 autocomplete results. Moves are chosen through autocomplete.
- Embed descriptions: 4096 characters. Message content: 2000 characters.
- Prefer private (ephemeral) replies for personal views such as character sheets; post rolls
  publicly.

## Testing against Discord

- Use the **dev Discord application** and dev Worker only. Never register commands, change the
  endpoint URL or deploy to the production application unless a person explicitly asks for it in
  that session.
- During development, register commands to a guild (they update instantly). Register global
  commands only for production.

## Secrets and data

- Secrets go in `.dev.vars` locally and in `wrangler secret` remotely: `DISCORD_PUBLIC_KEY`,
  `DISCORD_APPLICATION_ID`, and `DISCORD_TOKEN` (used only by the registration script). Never commit
  them, and never print them in logs.
- **MongoDB dumps of v1 data contain Discord user IDs and player-written text.** They live outside
  the repo. `dumps/` is git-ignored; never commit, upload or paste their contents anywhere. Use
  synthetic fixtures in tests.

## Legacy code (`legacy/`, or the repo root until Phase 1 moves it)

Treat v1 as read-only reference. Don't fix bugs in it, except to correct source text before
conversion. Loading `legacy/moves/*.js` pulls in `functions/*.js` and `mungu.js`, which try to
connect to MongoDB, so stub those modules in conversion scripts. The v1 storage format is documented
in PLAN.md under "Legacy data".

## Conventions

- Branch off `master`. Commit or push only when asked.
- Keep game YAML diffs focused, so non-programmers can review text changes.
- Contributors such as Patreon supporters fix move text through YAML PRs. Keep the schema errors
  readable.
