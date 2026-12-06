# ApocaBot Rebuild Plan

Living document for the 2026 rebuild. Update the checkboxes and the decision log as work lands.
For how to work in the codebase, see [CLAUDE.md](CLAUDE.md).

## Why we're rebuilding

- Discord has disabled the production bot because it reads `message.content`, which needs the
  privileged Message Content intent. The bot is verified but no longer approved for that intent.
- The v1 code uses discord.js v12, which targets Discord API versions that have been retired.
- v1 ran on Heroku's free tier, which no longer exists.
- v1 has 40 open Dependabot alerts, all from outdated or unused packages: `mongoose`, `redis`,
  `mongo` and `redis-jsonify` are listed but never imported.
- The code has bugs that a port would carry over:
  - Handler state is shared across concurrent messages, so one channel's data can be saved into
    another channel.
  - 13 functions are copied into each of the 10 games.
  - `("add" || "Add")` comparisons only ever match the first string.

## Target architecture

| Concern                 | Choice                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Discord integration     | Slash commands, buttons and modals over the **HTTP interactions endpoint**. No gateway connection, no privileged intents. |
| Runtime                 | **Cloudflare Workers**, TypeScript                                                                                        |
| Storage                 | **Cloudflare D1** (SQLite), schema changes as numbered migrations                                                         |
| Game content            | **YAML** in `games/`, validated with a schema, compiled to TypeScript at build time                                       |
| Game-specific mechanics | Small TypeScript "feature" modules (Hx, Debts, Strings…) that a game's YAML switches on                                   |
| Tests                   | Vitest, running in the Workers runtime pool                                                                               |
| CI                      | GitHub Actions: typecheck, lint, test, validate game data                                                                 |

### Request flow

1. Discord POSTs an interaction to the Worker.
2. The Worker verifies the Ed25519 signature and answers `PING` with `PONG`.
3. It routes the request by command name and loads the channel's campaign from D1.
4. It runs the command and replies within 3 seconds, or sends a deferred response and follows up.

### Proposed layout

```
games/                  # one YAML file per game (content only, no code)
  dungeon-world.yaml
  ...
schema/game.schema.ts   # zod schema for game YAML
scripts/
  build-games.ts        # YAML -> src/generated/games.ts (validated)
  register-commands.ts  # bulk-overwrite slash commands for an application
  convert-legacy.ts     # one-off: legacy/moves/*.js -> games/*.yaml
  migrate-mongo.ts      # one-off: Mongo dump -> D1 SQL
src/
  index.ts              # Worker entry: verify, route
  commands/             # one file per slash command
  features/             # game-specific mechanics (hx.ts, debts.ts, ...)
  engine/               # dice, move resolution, stat handling
  db/                   # typed queries
  generated/            # build output, not edited by hand
migrations/             # D1 SQL migrations
legacy/                 # v1 code, read-only reference until conversion is done
```

### Slash command surface (draft)

Discord allows at most 100 global commands and 25 fixed choices per option, so moves are picked
through **autocomplete**, not one command each.

| Command                                  | Purpose                                                                                                                                   |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `/game set <game>` / `/game info`        | Choose the game for this channel (creates a campaign)                                                                                     |
| `/campaign link <channel>`               | Share a campaign across channels (fixes issue #9)                                                                                         |
| `/move <name> [modifier]`                | Autocomplete from the channel's game; rolls if the move has a stat                                                                        |
| `/roll [dice] [modifier]`                | Defaults to 2d6; e.g. `1d8+str`, `2d6-1+1d4`                                                                                              |
| `/character show\|new\|edit`             | Sheet shown privately by default; edited through a modal                                                                                  |
| `/stat set\|shift <stat> <value>`        | Stat names autocomplete per game                                                                                                          |
| `/gear` / `/notes`                       | `add`, `remove`, `move`, `edit`, `list`, `clear` subcommands                                                                              |
| `/custom-move create\|use\|delete\|list` | Per-campaign custom moves                                                                                                                 |
| `/session end`                           | End-of-session / XP rules                                                                                                                 |
| Feature commands                         | `/hx`, `/debt`, `/string`, `/link`, `/giri`, `/condition`, … They reply with a clear error if the channel's game doesn't use the feature. |

Result messages get buttons such as "Roll again" and "Show full move".

### Data model (draft)

- `campaigns(id, guild_id NULL, game, created_at, updated_at)`
- `campaign_channels(channel_id PK, campaign_id)`
- `characters(id, campaign_id, user_id, name, stats JSON, feature_state JSON, updated_at)` with
  `UNIQUE(campaign_id, user_id)`
- `character_items(id, character_id, kind ['gear'|'note'], position, text)`
- `custom_moves(id, campaign_id, command, name, roll, text, hit, partial, miss)`

`guild_id` is nullable because v1 data only knows channel IDs. It is filled in on the first
interaction from that channel.

## Legacy data (MongoDB)

**Dump now, before any rebuild work.** The database is the only part of v1 that can't be
recreated, and it sits on infrastructure we're leaving. The bot is disabled, so the data is frozen:
a dump taken today is the authoritative snapshot.

1. `mongodump --uri "$DB_URI" --archive=apocabot-YYYYMMDD.archive.gz --gzip`. Also run
   `mongoexport` on the `userData` collection to JSON; the migration script is easier to develop
   against that.
2. Check the document counts in the dump against the live collection.
3. **Store it outside the repo**, encrypted, in two places. It holds Discord user IDs and free text
   that players typed. `dumps/` is git-ignored as a safety net only.
4. Leave the live database untouched until cutover, then take one last dump to confirm nothing
   changed.
5. After the migration is verified in production, delete the old database and rotate or revoke its
   credentials.

### v1 storage format (for the migration script)

Collection `userData` has one document per channel:
`{ channel: <channelId>, data: <JSON string>, updated: <unix seconds> }`.
There is also one special document whose `channel` is `"COUNTER"` (usage counter; drop it).

The parsed `data` object contains:

- Channel-level keys:
  - `GAME`, `PREFIX` (drop) and `gameIcon` (drop)
  - `CUSTOM`: custom moves keyed by name, with `command`, `name`, `roll`, `text`, `success`,
    `mixed` and `fail`
  - `TEAM`, `PREP` and `EXP_ON_MISS`: game-specific
- One key per Discord user ID holding the character:
  - `NAME` plus uppercase stat keys
  - `GEAR` and `NOTES` arrays
  - Feature data: `HX`, `CONDITIONS`, `SPIKE`, `OWEDTOME`/`OWEDTOTHEM`, `OVERME`/`OVERTHEM`,
    `LINKS`, `GIRI`, `STRINGS`, `factions`, `DAM`

Before writing the mapping, confirm the exact shapes against the dump, not against this list.

Open question: do we migrate everything, or only channels updated in the last N years? `updated`
makes that easy to filter.

## Phases

### Phase 0: Preserve and triage

- [x] Dump MongoDB: `apocabot-20261206.archive.gz` (mongodump) and `apocabot-userData-20261206.json`
      (mongoexport), 4527 documents each
- [x] Confirm 4527 against the Atlas collection count
- [x] Encrypt the dumps and store them off-machine (Google Drive); delete the temporary `read_only` Atlas user
- [ ] Second encrypted copy somewhere other than Google Drive
- [ ] Remove the temporary IP entry from Atlas Network Access (if not already done)
- [x] Tag `master` as `v1-final` (after merging #24 and #6)
- [x] Close Dependabot PRs #7, #10, #13–17, #19 and #23, explaining that the rebuild replaces those dependencies
- [x] Merge PR #24 (MotW 7–9 text fix) so it's in the legacy source the converter reads
- [x] Review PR #6 (Urban Shadows menu cleanup): merged; its `!corrupt` alias and missing spaces are fixed on `rebuild/v2`
- [x] Close issue #12 (the cause was the user's own link-preview setting)
- [ ] Create a separate **dev Discord application** for testing; never point experiments at the
      production app

### Phase 1: Scaffold

- [x] Move v1 files into `legacy/`
- [x] Set up the Worker project: TypeScript, wrangler config, Vitest (`@cloudflare/vitest-plugin`), ESLint, Prettier
      (the D1 binding moved to Phase 2, where the first table is needed)
- [x] Signature verification and `PING`
- [x] Write `scripts/register-commands.ts` (guild-scoped for dev, global for prod)
- [x] `/roll` with a dice parser and full unit tests (tested locally; live test waits on the server below)
- [x] GitHub Actions CI
- [ ] Fill in `.dev.vars`; `npm run deploy`; `npx wrangler secret put DISCORD_PUBLIC_KEY`
- [ ] Set the dev app's Interactions Endpoint URL to `https://apocabot-dev.<subdomain>.workers.dev/interactions`
- [ ] Install the dev app in the test server (needs Manage Server); `npm run register:dev`; try `/roll`

### Phase 2: Game data pipeline, with Dungeon World as the pilot

- [ ] Create the D1 database and add its binding to `wrangler.jsonc`

- [ ] zod schema for game YAML; `build-games.ts` generates `src/generated/games.ts`
- [ ] `convert-legacy.ts`: load `legacy/moves/*.js` with stub modules for `functions/*`, `general`
      and `mungu` (loading the real ones tries to connect to Mongo), then write the YAML. Map
      `functions.moveRoll` to a rolled move, `return this.text` to a text move, and anything else to
      a feature reference.
- [ ] Hand-review `games/dungeon-world.yaml`
- [ ] D1 migration 0001: campaigns, channels, characters, items
- [ ] `/game`, `/move` (autocomplete), `/character`, `/stat`

### Phase 3: Shared features

- [ ] `/gear`, `/notes`
- [ ] `/custom-move`
- [ ] `/campaign link`
- [ ] `/session end`, buttons, modal-based sheet editing

### Phase 4: Remaining games

Each game gets its YAML converted and reviewed, and its feature modules built and tested.

- [ ] Apocalypse World (Hx)
- [ ] Burned Over (Hx)
- [ ] Masks (Conditions, Influence, Team)
- [ ] Monsterhearts (Strings, Conditions)
- [ ] Monster of the Week (Experience on a miss)
- [ ] The Sprawl (Links, Corps, NPCs, Drones, Weapons, Mission clock?)
- [ ] The Veil (states, Spike)
- [ ] Uncharted Worlds
- [ ] Urban Shadows (Debts, Factions, Corruption)

### Phase 5: Data migration

- [ ] `migrate-mongo.ts`: dump → SQL; drop legacy keys we no longer use
- [ ] Dry run into a scratch D1 database; write a report (channels, characters, skipped records
      and why)
- [ ] Spot-check migrated sheets in the dev app

### Phase 6: Cutover

- [ ] Deploy the production Worker with the production D1 database; run the migration
- [ ] Set the production app's Interactions Endpoint URL; register global commands
- [ ] Turn off the Message Content intent request in the Developer Portal
- [ ] Write the README: what the bot does, the commands, and how to self-host (closes #18)
- [ ] Post an announcement (Patreon and GitHub) explaining the switch from `!` to `/` commands
- [ ] Close issues #9, #20, #21 and #22 with notes
- [ ] Delete `legacy/` from the main branch (it stays in the `v1-final` tag); retire the old database

## Open questions

- Content licensing: v1 reproduces full move text from commercial books. Dungeon World is CC-BY;
  most of the others are not. Do we keep the full text, ask publishers, or switch to summaries
  plus page references?
- Legacy data retention window (see above).
- Should character sheets be per campaign (current draft) or per server?
- Patreon-only content: is anything gated in v2?

## Decision log

| Date       | Decision                                                                                                                                                                           |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-06 | Rewrite rather than port. Slash commands over the HTTP interactions endpoint, on Cloudflare Workers and D1, in TypeScript.                                                         |
| 2026-12-06 | Game content moves to YAML; code is shared, and game mechanics become opt-in feature modules.                                                                                      |
| 2026-12-06 | Dump MongoDB before the rebuild starts; migrate from the dump at cutover.                                                                                                          |
| 2026-12-06 | v2 work happens on the `rebuild/v2` branch; v1 is preserved at tag `v1-final`.                                                                                                     |
| 2026-12-06 | Phase 1 tooling: TypeScript 6.0 (typescript-eslint doesn't support 7 yet), Vitest 5 with `@cloudflare/vitest-plugin` (the old `vitest-pool-workers` is deprecated), Node 24 in CI. |
| 2026-12-06 | `/roll` keeps v1's limits (200 dice, 2000 sides) and shows the PbtA outcome band only for a plain 2d6 roll plus modifiers.                                                         |
| 2026-12-06 | Dump taken: 4527 documents in `userData` (about 4526 channels plus the `COUNTER` doc).                                                                                             |
