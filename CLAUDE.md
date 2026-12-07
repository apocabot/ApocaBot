# CLAUDE.md

ApocaBot is a Discord bot for Powered by the Apocalypse (PbtA) tabletop games. It handles character
sheets, stat-aware dice rolls and move lookups for 10 games.

**Status: v2 is live.** v2 (slash commands on Cloudflare Workers and D1) replaced v1 (discord.js
v12, `!` prefix commands, MongoDB, Heroku) in December 2026. [PLAN.md](PLAN.md) has the phases, the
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

```
npm run check            # typecheck + lint + format check + tests (what CI runs)
npm test                 # vitest, inside the Workers runtime
npm run dev              # wrangler dev on localhost:8787 (reads .dev.vars)
npm run types            # regenerate worker-configuration.d.ts after changing wrangler.jsonc or .dev.vars names
npm run register:dev     # register slash commands in DISCORD_DEV_GUILD_ID
npm run register:global  # register global commands for the dev app (.dev.vars)
npm run register:prod    # production app's global commands from .prod.vars: only when a person explicitly asks
npm run deploy           # deploy the dev Worker (apocabot-dev)
npm run build:games      # validate games/*.yaml and write src/generated/games.ts (pre-hooks run this for you)
npm run build:games -- --only=masks      # validate/build only some games (or ONLY_GAMES=...)
npm run migrate:mongo -- <export.json> --out <dir outside repo>   # v1 Mongo export -> SQL + report
npm run db:migrate:local # apply migrations/ to the local D1 used by npm run dev
npm run db:migrate:dev   # apply migrations/ to the remote dev D1 (do this before deploying a new migration)
npx wrangler deploy --env production   # production: only when a person explicitly asks
npx wrangler d1 migrations apply DB --remote --env production   # production D1 `apocabot`: same rule
```

### Layout notes

- `src/index.ts`: Worker entry. Serves `POST /interactions` (the URL to give Discord) and a
  `GET /` health check.
- `src/commands/`: one file per slash command, exporting a `Command` (definition and `execute`).
  Add new commands to `src/commands/index.ts`. The registration script imports that list, so
  command files must not import anything that only works inside Workers.
- `src/engine/`: pure game logic: `dice.ts` (expressions), `sheet.ts` (stat defaults, set/shift
  rules, rendering) and `moves.ts` (resolving a move into a roll and outcome). Take randomness as
  a `Rng` parameter so tests can pass a fixed sequence.
- `src/engine/text.ts`: `plainName` and `plainText`. Player-written text goes through them when
  it's saved and again when it's read (older rows and v1 data may hold anything). Use them for
  any new kind of player text.
- `src/games/index.ts`: lookups over the compiled games (`getGame`, `searchMoves`, `findStat`,
  `choosableStats`). Types come from `schema/game.schema.ts`.
- `src/db/`: typed D1 queries. Change characters only through `updateCharacter` (it handles
  concurrent writes).
- `src/commands/context.ts`: `requireTable` (campaign and game for the channel) and
  `requireMyCharacter`. They throw `UserError`, which the router turns into a private reply.
  Throw `UserError` for anything the player should read, and plain `Error` for bugs.
- `src/env.ts`: `AppEnv`, the `Env` with `DB` guaranteed. Commands take `AppEnv`.
- Game mechanics, mostly configured in YAML:
  - `src/engine/relations.ts`: Hx, Strings, Debts... Each relation id becomes a command from
    `src/commands/relations.ts`.
  - `src/commands/mark.ts`: `/mark` and `/clear`, for checks and tracks.
  - `src/engine/generate.ts` with `games/generators/*.yaml`.
  - `src/engine/spikes.ts`: The Veil, the only coded feature.
  - Character feature data lives in `characters.feature_state` (`FeatureState` in
    `src/engine/state.ts`); shared stats and options live in `campaigns.state` (`CampaignState`).
  - Before adding code for a new game's mechanic, check whether a stat type, relation or
    generator already covers it.
- Sheet functions take a `Scope` (`name` plus `stats`): pass the game for character stats, or
  `campaignScope(game)` for shared stats.
- Buttons and modals: `src/discord/components.ts` builds them. The `custom_id` is
  `<command>:<action>:<payload>` (100 characters max), and the router calls that command's `button`
  or `modal` handler. Put everything the handler needs in the payload; don't keep server-side
  state. Modals use Label components (action rows in modals are deprecated). A failed modal closes
  the form, so return the player's input in the error (see `customMove.ts`).
- Tests: `click(...)` and `submit(...)` in `test/helpers.ts` drive buttons and modals.
- Tests: `test/helpers.ts` has `run(...)` and `autocomplete(...)` to drive commands against a real
  local D1 (migrations applied in `test/setup.ts`). Use `newChannel()` so tests don't share
  campaigns.
- `discord-api-types` ships CommonJS. `vitest.config.ts` pre-bundles it for the test runtime; keep
  that in place.
- npm 11 blocks install scripts unless they're allowed: `package.json` `allowScripts` lists
  `esbuild` and `workerd`. When upgrading those packages, run `npm install-scripts ls` and approve the
  new versions.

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
  `DISCORD_APPLICATION_ID`, and `DISCORD_TOKEN` (used only by the registration script). The
  production app's ID and token for registration go in `.prod.vars` (git-ignored). Never commit
  them, and never print them in logs.
- **MongoDB dumps of v1 data contain Discord user IDs and player-written text.** They live outside
  the repo. `dumps/` is git-ignored; never commit, upload or paste their contents anywhere. Use
  synthetic fixtures in tests.

## Legacy code

v1 is preserved at the git tag `v1-final` (its code was in `legacy/` during the rebuild, along with
`scripts/convert-legacy.ts`, which drafted the game YAML from it). Read it there if you need to
check how v1 behaved; don't restore it. The v1 storage format is documented in PLAN.md under
"Legacy data", and `scripts/migrate-mongo.ts` maps it to D1.

## Conventions

- When you add or change a command, an option, or anything players see (sheet controls, replies,
  what a command asks first), review README.md and update it in the same change. It's the player
  documentation.
- Branch off `master`. Commit or push only when asked.
- Keep game YAML diffs focused, so non-programmers can review text changes.
- Contributors such as Patreon supporters fix move text through YAML PRs. Keep the schema errors
  readable.
