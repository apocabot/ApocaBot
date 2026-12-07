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
  convert-legacy.ts     # one-off: legacy/moves/*.js -> games/*.yaml (removed after Phase 6; in v1-final)
  migrate-mongo.ts      # one-off: Mongo dump -> D1 SQL
src/
  index.ts              # Worker entry: verify, route
  commands/             # one file per slash command
  features/             # game-specific mechanics (hx.ts, debts.ts, ...)
  engine/               # dice, move resolution, stat handling
  db/                   # typed queries
  generated/            # build output, not edited by hand
migrations/             # D1 SQL migrations
legacy/                 # v1 code during the rebuild (removed in Phase 6; kept at tag v1-final)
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

Shapes confirmed against the 2026-12-06 export (checked with scripts that print counts and
masked patterns only, never IDs or text):

- `updated` is unix seconds. `data` is a JSON string, except in 472 documents where v1 wrote the
  data object into `channel` and left `data` null: those have no channel ID and can't be migrated.
  Besides `COUNTER` there is a `TESTCOUNTER` document.
- Tracks are strings: `"3 / 5"`, `"6 / 5 IMPROVE!"`. Harm clocks are `"It's 9 o'clock"` (Apocalypse
  World, Burned Over) or `"It's 21:00."` (The Sprawl). An unset Dungeon World damage die is the
  help text `"!set dam+(d4 : d6 : ...)"`. Uncharted Worlds uses short keys (`MET`, `EXP` for
  Expertise, `INT` for Interface...).
- Masks `CONDITIONS` is a space-separated string (`" Angry Insecure"`); Monsterhearts
  `CONDITIONS` is an array of free text; Urban Shadows faction marks are `factions: ["night"]`.
- Relations: `HX`, `LINKS`, `GIRI`, `STRINGS`, `OWEDTOME`, `OWEDTOTHEM` are `{ name: number }`;
  Masks `OVERME`/`OVERTHEM` are arrays of names with `''` placeholders. 12 Monsterhearts
  `STRINGS` are a bare number (dropped).
- The Veil's states are `[value, spikes]`; `SPIKE` is `[stateKey, locked]`.
- Custom moves: `roll` is `"2d6 +cool"`-style (`"0d6"` was used for text-only moves); outcomes
  start `"On a 10+, "`; names were stored upper-cased.
- About a quarter of characters are empty (blank name, default stats): v1 created one whenever
  someone ran a command.

`scripts/migrate-mongo.ts` (mapping in `scripts/lib/legacy-data.ts`) turns the export into SQL and
a report of counts and reasons. Run it with `--out` outside the repo (it refuses to write player
data inside it, except under `dumps/`).

Retention window: migrate everything (decided 2026-12-06; see the decision log).

## Phases

### Phase 0: Preserve and triage

- [x] Dump MongoDB: `apocabot-20261206.archive.gz` (mongodump) and `apocabot-userData-20261206.json`
      (mongoexport), 4527 documents each
- [x] Confirm 4527 against the Atlas collection count
- [x] Encrypt the dumps and store them off-machine (Google Drive); delete the temporary `read_only` Atlas user
- [x] Second encrypted copy somewhere other than Google Drive (the local copy in `~/apocabot-dumps`)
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
- [x] Fill in `.dev.vars`; `npm run deploy`; `npx wrangler secret put DISCORD_PUBLIC_KEY`
- [x] Set the dev app's Interactions Endpoint URL to `https://apocabot-dev.apocabot-dev.workers.dev/interactions`
- [x] Install the dev app in the test server; `npm run register:dev`; `/roll` works live

### Phase 2: Game data pipeline, with Dungeon World as the pilot

- [x] Create the D1 database (`apocabot-dev`) and add its binding to `wrangler.jsonc`
- [x] zod schema for game YAML (`schema/game.schema.ts`); `build-games.ts` validates with line
      numbers and plain-language errors, and generates `src/generated/games.ts` (git-ignored, rebuilt
      by npm pre-hooks)
- [x] `convert-legacy.ts`: v1 menus become categories, `moveRoll` becomes a rolled move
      (`num` → `plain`, `stat` → `choose`, `faction` → `{ choose: faction }`), `damage` becomes
      `{ dice: dam }`, and any other handler is reported as needing a feature module. It prints a
      review list (leftover `!commands`, moves missing from menus) and won't overwrite a reviewed
      file without `--force`.
- [x] Hand-review `games/dungeon-world.yaml`. Fixed: Manage Provisions rolled +INT but says +WIS
      (v1 bug), the three empty journey-job texts, the `!quarter` alias that never worked, XP max
      (Level + 7), HP floor 0, typos, title case, leftover `!camp`/`!hunker`/`!aid` text. Added CC-BY
      credits.
- [x] D1 migration 0001: campaigns, campaign_channels, characters (with `version` for optimistic
      concurrency), character_items
- [x] `/game set|info`, `/move` (autocomplete for names and stats, `bonus`, `stat`),
      `/character new|show|rename`, `/stat set|shift`, and `/roll` with stats
- [x] Deployed to dev; migration applied remotely; commands registered in the test server
- [ ] Play-test in the test server (see "Phase 2 play-test" below)

#### Phase 2 play-test

1. `/game set game:Dungeon World`, then `/character new name:<anything>`
2. `/stat set values:str+2 dex+1 con-1 dam d8 hp 19`, then `/stat shift changes:hp-5 xp+1`
3. `/move` with `hack`, `defy` (+ `stat`), `dam` (+ `bonus: +1d4`) and `end of session`
4. `/roll dice:1d8+str`, `/character show` (private) and `/character show share:True`
5. Note anything that reads wrong; text fixes go in `games/dungeon-world.yaml`

### Phase 3: Shared features

- [x] `/gear`, `/notes`: `list` (private unless `share`), `add`, `remove`, `edit`, `move`, `clear`
      (needs `confirm`). Shown on `/character show`; cleared when a character is replaced.
- [x] `/custom-move create|edit|delete|list`: create and edit use a form, with outcomes written
      as lines starting `10+` / `7-9` / `6-` (`12+` optional). Custom moves appear in `/move`
      autocomplete next to game moves. If the form has a problem, the reply gives back what the
      player typed. Migration 0002.
- [x] `/campaign link|unlink`: share one campaign across channels or threads in the same server;
      `/game info` lists the linked channels (closes #9)
- [x] Buttons: "Roll this move" on `/move` results and "Roll again" on `/roll` (whoever clicks
      rolls with their own character)
- [x] `/character edit`: a form with the name and every stat, one per line
- [x] ~~`/session end`~~: dropped; `/move end` finds each game's end-of-session move
- [x] Deployed to dev (migration 0002 applied); 9 commands registered in the test server
- [ ] Play-test (see below). The custom-move form renders correctly in the Discord client.

#### Phase 3 play-test

1. `/gear add` a few items, then `/gear move`, `edit` and `remove`; `/notes add`; `/character show`
2. `/custom-move create` with roll `+dex` and three outcome lines; roll it via `/move`; then
   `/custom-move edit` it
3. Click "Roll this move" on someone else's roll; click "Roll again" under a `/roll`
4. `/character edit`: change a few stats and the name
5. In a second channel or a thread: `/campaign link` to the first channel, then `/character show`

### Phase 4: Remaining games

Game rules live in YAML with a few general mechanisms; only The Veil's spikes are code.

- [x] Specs of v1's game-specific mechanics, read from `legacy/functions/*` (bugs not copied)
- [x] Schema additions:
  - stat types `clock` (harm clocks with a label per segment) and `checks` (fixed choices or
    free text, `affects` gives roll penalties)
  - stat `aliases`; track `notes` at thresholds; `cap_note`
  - roll `{ count: <checks stat> }`
  - `critical_at`; `on_miss`; `campaign_stats`; `relations`; `generators`; `features: [spikes]`
- [x] Relations: one engine for number (Hx, Links, Giri), count (Strings, Debts) and flag
      (Influence), with sides, overflow/underflow wraps that mark XP, and `/move with:` for rolls.
      Each relation id is a command: `/hx`, `/strings`, `/links`, `/giri`, `/debts`, `/influence`.
- [x] `/mark` and `/clear` for conditions, faction marks, free-text conditions and tracks (mark
      XP, clear corruption), plus shared stats
- [x] Shared stats (Masks Team, The Veil Prep) in `campaigns.state` (migration 0003), editable
      with `/stat` and `/mark`
- [x] `/game option` for optional rules (mark Potential/XP on a miss, now applied automatically
      rather than v1's reminder)
- [x] `/generate` from `games/generators/cyberpunk.yaml` (shared by The Sprawl and The Veil);
      `/spike` and automatic spikes on `/move` for The Veil
- [x] All nine games converted and hand-reviewed (by parallel agents, then checked together):
  - [x] Apocalypse World (Hx, harm clock)
  - [x] Burned Over (Hx, harm clock)
  - [x] Masks (labels, conditions with penalties, Influence, Team, Potential on a miss)
  - [x] Monsterhearts (Strings, free-text conditions, XP on a miss)
  - [x] Monster of the Week (luck, harm thresholds)
  - [x] The Sprawl (Links, harm clock, Cred, generators)
  - [x] The Veil (states with spikes, Giri, Prep, generators)
  - [x] Uncharted Worlds (13+ great success)
  - [x] Urban Shadows (Debts, faction marks, corruption)
- [x] Smoke test of every game: set game, create character, set stats, roll a move (119 tests)
- [x] Deployed to dev (migration 0003); 19 commands registered
- [ ] Play-test a few games in the test server
- [x] Answer the content questions below: two changes, the rest kept as converted (see the decision log)

#### Content questions from conversion (resolved 2026-12-06)

The agents kept v1's text and noted where it may differ from the books. Resolved: Big Magic is
text-only, Reject Influence rolls a chosen Label, the nested Suffer Harm lists are flattened, and
everything else keeps the converted wording until play shows otherwise.

- **Apocalypse World:** Suffer Harm uses a nested list; check it renders well in Discord. Help or
  Interfere keeps v1's +2/-2 wording.
- **Burned Over:** the "help/interrupt an NPC" texts were rewritten (v1 reused the PC text). The
  game's author isn't credited because v1 doesn't name them.
- **Monster of the Week:** Big Magic rolls +Weird as in v1; the book may make it a negotiation
  with no roll. Protect Someone's 10+ now says "Also choose an extra:".
- **Masks:** should Reject Influence roll a Label? (Currently a plain 2d6 + bonus.) No text move
  explains Influence any more; `/influence` covers tracking.
- **The Veil:** Leverage is `plain` and players add Giri with `/move with:`. Link rolls a chosen
  state, but its text only says "and roll".
- **The Sprawl:** Declare a Contact, Produce Equipment, Reveal Knowledge and Conduct an
  Operation are under "Other Moves" (v1's grouping).
- **Uncharted Worlds:** Shields Up lets the player choose a stat, which may not match the rules.
- **Urban Shadows:** Lead a Group into Battle's 7–9 wording was reconstructed. Check the
  category names "Battle Moves" and "Debt Moves" (Drop Someone's Name).

### Phase 5: Data migration

- [x] `migrate-mongo.ts`: dump → SQL; drop legacy keys we no longer use
      (`npm run migrate:mongo -- <export.json> --out <dir> [--since=YYYY-MM-DD]`)
- [x] Dry run into a scratch D1 database; write a report (channels, characters, skipped records
      and why). Result (no cutoff): 4,042 campaigns, 5,340 characters, 3,075 gear, 1,130 notes,
      1,323 custom moves, 7,838 relation entries. Skipped: 1,311 empty characters, 472 documents
      with no channel ID, 10 channels with no game, 2 counters, 1 duplicate channel, 1 custom move
      with no text. Every migrated sheet renders, and stats were re-checked against the source
      (modifiers, tracks, clocks, dice). 84 over-cap tracks and 4 out-of-range Masks labels were
      clamped; 52 custom moves that don't roll 2d6 had their outcomes moved into their text.
- [x] Remote import path checked: the synthetic fixture (`test/fixtures/legacy-docs.ts`) loaded
      into the dev D1 with `wrangler d1 execute --remote --file`, then deleted
- [ ] Spot-check migrated sheets in the dev app: a synthetic Dungeon World v1 channel (the
      fixture's character, gear, notes and two custom moves) is loaded into the test thread
      (real data stays out of dev). See "Phase 5 spot-check" below.
- [x] Retention window: migrate everything (no `--since`), with the skips and checks above

#### Phase 5 spot-check

In the test thread, which holds the migrated Dungeon World campaign:

1. `/character show`: Bramble, STR +2, damage d8, XP 4 / 9 at level 2, gear Rope and Lantern
   (the blank v1 entry dropped), one note
2. `/custom-move list`: Fly High (roll 2d6+wis) and Old Lore (text only)
3. `/move` Fly High rolls with outcome bands; Old Lore shows its outcomes in the text, without
   v1's "undefined"
4. `/game info` works, and the campaign picks up the server ID on first use

### Pre-cutover code review (2026-12-06)

A review of all v2 code found 10 issues; all fixed, each with a test in `test/edge-cases.test.ts`:

- [x] Concurrent Veil rolls could overwrite each other's spikes (now re-applied at save time)
- [x] `/stat` mixing character and shared stats could save half a change before reporting an error
- [x] Two removals or moves of the same gear/notes entry could leave duplicate positions
- [x] Stat ids containing `_` couldn't be found by id
- [x] `/character edit` lost the player's input on an error (CLAUDE.md rule)
- [x] `/move with:` without a character errored instead of showing the move text
- [x] Names containing `|` broke the "Roll this move" button
- [x] Module-level sticky regex in the dice parser (CLAUDE.md rule)
- [x] Relation wraps always said "mark experience", whatever the YAML marks
- [x] Many custom moves could push every game move out of `/move` autocomplete

### Phase 6: Cutover

- [x] Deploy the production Worker with the production D1 database; run the migration
      (2026-12-06: D1 `apocabot`, migrations 0001–0003, all v1 data from the 2026-12-06 export:
      4,042 campaigns, 5,340 characters, 3,075 gear, 1,130 notes, 1,323 custom moves, matching
      the dry run. Worker `apocabot` at `https://apocabot.apocabot-dev.workers.dev`. The SQL and
      report are in `~/apocabot-dumps/migration-20261206/`, outside the repo.)
- [x] Set the production secret: `npx wrangler secret put DISCORD_PUBLIC_KEY --env production`
- [x] `npm run register:prod` (reads `.prod.vars`; refuses any app but 723981824455344180, and
      the dev scripts refuse that app)
- [x] Set the production app's Interactions Endpoint URL to
      `https://apocabot.apocabot-dev.workers.dev/interactions`; register global commands
- [x] Turn off the Message Content intent request in the Developer Portal (already off: the
      request was denied, which started this rebuild)
- [x] Write the README: what the bot does, the commands, and how to self-host (closes #18)
- [ ] Post an announcement (Patreon and GitHub) explaining the switch from `!` to `/` commands
      (the original author, in the days after cutover)
- [x] Close issues #9, #18, #20, #21 and #22 with notes
- [x] Delete `legacy/` and `scripts/convert-legacy.ts` (both stay in the `v1-final` tag); merge
      `rebuild/v2` into `master`
- [x] ~~Rename `master` to `main`~~: staying on `master` for now (CI runs on both if that changes)
- [x] Back up production D1: `~/apocabot-dumps/d1-apocabot-20261207.sql` (`wrangler d1 export`,
      taken right after cutover; restores cleanly into an empty database). Time Travel restore
      point at cutover: bookmark `00000003-00000000-0000513a-6daea243cbd3f336209af8f912e6ef52`
      (Time Travel keeps 7 days on the free plan, 30 on paid).
- [ ] Automate weekly D1 exports to R2 with a scheduled Worker (small follow-up)
- [ ] Retire the old database: make the second off-Google-Drive backup first (Phase 0), then delete
      the Atlas database and its users/IP entries, and the Heroku app and its config vars (the old
      bot token there was already invalidated by the token reset)

### Phase 7: Enhancements (after cutover)

A visual character sheet with stats, gear and move list, so players need fewer slash commands.
Two approaches, possibly both:

- **Interactive sheet messages (Components V2).** The bot posts a sheet as a rich message with
  sections, buttons (±HP, mark XP, roll a stat) and a move picker, and updates it in place. It
  works on desktop and mobile with no new infrastructure: it's the same Worker and the same
  `custom_id` routing as Phase 3. Smaller step; do it first.
- **A Discord Activity.** A small web app that opens in a panel inside Discord (via the Embedded
  App SDK), with a full character sheet UI. It would be served by the same Worker and read the
  same D1 data. This needs a front-end build, a Discord OAuth2 token exchange and URL mappings in
  the Developer Portal. Check how it lays out on desktop vs mobile before committing to it.

Slash commands stay either way: they're the quick path and what screen readers handle best.

#### Interactive sheet (branch `sheet`)

- [x] `/character show` is a Components V2 sheet, built from each game's YAML: "Roll a stat",
      − / + for counters, tracks, clocks and shared stats, a roll button per die stat, a
      multi-select per fixed-choice checks stat, add/clear for free-text conditions, a Basic Moves
      menu and a Custom moves menu, Add gear / Add note / Edit sheet / Refresh
- [x] Clicks redraw the sheet in place (UPDATE_MESSAGE) and post rolls for the table as a
      follow-up message (`src/discord/followup.ts`); choose-a-stat moves ask for the stat in the
      sheet; text-only moves are shown privately; only the owner can use the controls; other
      players' sheets are read-only
- [x] Hardening after the first play-test: numbers change through a Change button and a form
      (`-3`, `+1`, or `12` to set, plus an optional note) instead of ±1 buttons; every change
      from a sheet (numbers, conditions, gear, the edit form) is posted publicly like `/stat`,
      numbers with an owner-only Undo that works only if the value hasn't changed since (notes
      aren't posted); choosing a move opens it in the sheet with Roll / a stat menu and Close,
      so choosing never rolls; `/move`'s button is now "Roll again"
- [x] Per-stat example notes in the Change form (`change_hint` in the game YAML)
- [x] Change buttons for rolled stats too (Masks Labels shift in play). Buttons rather than a menu,
      because a menu that opens a form stays stuck on its choice when the form is cancelled.
      Amounts: `+1`/`-3` add or subtract, `=12`/`=-1` set; a bare `1` is refused (too easy to mean +1).
- [x] Tests for every game's layout against Discord's limits (`test/interactive-sheet.test.ts`)
- [x] `/stat set|shift note:` (like the sheet's note); option descriptions say their defaults;
      `/move` on a choose-a-stat move without `stat` replies privately with a stat menu and posts
      the roll, instead of an error
- [x] Review fixes (code review + design review): older sheets apply only what was toggled (a
      stale sheet can't undo a `/mark`), conditions are cleared by text not position, sheet ids
      carry the campaign id (old sheets fail clearly after `/game set`), menus stay within 25
      options (schema caps `choices` at 25), the text budget counts control labels, follow-ups
      retry for ~10 s and honour 429 then tell the player privately, Undo goes through `applySet`,
      clocks show their step in the Change form, notes can't break formatting, the edit form
      doesn't post "No changes.", the sheet shows when it was last drawn
- [x] Notes are private: shown only on your own private sheet (not on shared sheets or other
      players' views); `/notes` replies are private (`/notes list share:True` still posts)
- [x] Bonus −1 / +1 buttons on an opened move (−3 to +3), carried into its Roll control
- [x] Undo for condition changes and added gear, as well as numbers
- [x] The Change form takes several stats on a character: `danger+1 savior-1` (one post, one Undo)
- [x] Layout: short values (counters, tracks, dice) share one line after the stats; clocks and
      conditions keep their own lines; track notes are in brackets ("5 / 7 (Unstable!)"). Roll
      buttons for dice sit under the move menus. Edit gear / Edit notes open the whole list in one
      form (gear one per line, notes separated by blank lines); gear changes are posted (no Undo)
- [ ] Next session (medium): relation controls on the sheet (Hx, Strings, Debts...); favourite
      moves (each character picks playbook moves for a second menu, in `feature_state`); a GM
      table view (one read-only message with every character's harm and conditions)
- [ ] Later: pinned sheets that update themselves after slash-command changes (needs the bot
      token in the Worker and a table of posted sheets)
- [ ] Play-test in the dev server (Dungeon World first), then merge to `master`

## Open questions

- Content licensing: v1 reproduces full move text from commercial books. Dungeon World is CC-BY;
  most of the others are not. Do we keep the full text, ask publishers, or switch to summaries
  plus page references?
- Should character sheets be per campaign (current draft) or per server?
- Patreon-only content: is anything gated in v2?

## Decision log

| Date       | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-06 | Rewrite rather than port. Slash commands over the HTTP interactions endpoint, on Cloudflare Workers and D1, in TypeScript.                                                                                                                                                                                                                                                                                                                                    |
| 2026-12-06 | Game content moves to YAML; code is shared, and game mechanics become opt-in feature modules.                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-06 | Dump MongoDB before the rebuild starts; migrate from the dump at cutover.                                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-12-06 | v2 work happens on the `rebuild/v2` branch; v1 is preserved at tag `v1-final`.                                                                                                                                                                                                                                                                                                                                                                                |
| 2026-12-06 | Game YAML: `roll:` is a stat id, `choose`, `{ choose: group }`, `plain` or `{ dice: expr }`. Stat types are `modifier`, `counter`, `track` (`max` may be another stat plus a constant) and `die`. A game-level `critical: always\|advanced` decides whether 12+ replaces 10+ (Uncharted Worlds) or is shown as an advanced-move note (Apocalypse World and others).                                                                                           |
| 2026-12-06 | `/stat set` and `/stat shift` take free text (`str+1 hp 19 dam d8`) rather than one option per stat, to keep v1's quick setup. `set` rejects out-of-range values; `shift` clamps and says so.                                                                                                                                                                                                                                                                 |
| 2026-12-06 | `/game set` on a channel that already has a campaign starts a new campaign. The old one and its characters stay in the database (v1 deleted them).                                                                                                                                                                                                                                                                                                            |
| 2026-12-06 | Character writes use a `version` column (optimistic concurrency, 3 attempts), so simultaneous commands can't overwrite each other.                                                                                                                                                                                                                                                                                                                            |
| 2026-12-06 | `/move` without a character still shows the move text, with a hint, instead of an error.                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-06 | Game mechanics are data where possible. New stat types (`clock`, `checks`), relations, shared stats and generators cover eight of the nine games; only The Veil's spikes are code (`src/engine/spikes.ts`).                                                                                                                                                                                                                                                   |
| 2026-12-06 | Each relation id becomes its own command (`/hx`, `/strings`...), because players know the names. Games that share an id (Apocalypse World and Burned Over `/hx`) must define it the same way; the build checks this.                                                                                                                                                                                                                                          |
| 2026-12-06 | v1 only _reminded_ players to mark XP on a miss, and said "mark experience" when Hx wrapped without marking it. v2 marks both automatically and says what changed.                                                                                                                                                                                                                                                                                            |
| 2026-12-06 | `/mark` prefers checkbox choices over stats with the same name (Urban Shadows "night" means the faction mark, not the Night stat), and never changes modifier stats.                                                                                                                                                                                                                                                                                          |
| 2026-12-06 | v1's spike bugs fixed: setting 5 spikes by hand now spikes the state, and 0 alleviates it.                                                                                                                                                                                                                                                                                                                                                                    |
| 2026-12-06 | A visual sheet (interactive messages, then possibly a Discord Activity) is deferred to Phase 7, after cutover.                                                                                                                                                                                                                                                                                                                                                |
| 2026-12-06 | Custom moves live in `/move` (autocomplete value `custom:<slug>`) rather than a separate "use" command. Their roll is any dice expression: 2d6-style rolls get outcome bands, other dice just total.                                                                                                                                                                                                                                                          |
| 2026-12-06 | Buttons and forms use custom_id `<command>:<action>:<payload>`, routed to the command's `button`/`modal` handler. Buttons hold all the state they need, so old messages keep working after a redeploy.                                                                                                                                                                                                                                                        |
| 2026-12-06 | Dropped `/session end`; `/move end` finds each game's end-of-session move, so a separate command adds nothing.                                                                                                                                                                                                                                                                                                                                                |
| 2026-12-06 | `/campaign link` only works within one server, and only once the target campaign's server is known (filled in on first use for migrated v1 campaigns).                                                                                                                                                                                                                                                                                                        |
| 2026-12-06 | Phase 1 tooling: TypeScript 6.0 (typescript-eslint doesn't support 7 yet), Vitest 5 with `@cloudflare/vitest-plugin` (the old `vitest-pool-workers` is deprecated), Node 24 in CI.                                                                                                                                                                                                                                                                            |
| 2026-12-06 | `/roll` keeps v1's limits (200 dice, 2000 sides) and shows the PbtA outcome band only for a plain 2d6 roll plus modifiers.                                                                                                                                                                                                                                                                                                                                    |
| 2026-12-06 | Phase 4 content questions: accepted v1 wording; fix in play if wrong. Two exceptions: Monster of the Week Big Magic is text-only (the Keeper sets requirements, no roll), and Masks Reject Someone's Influence rolls a Label the player chooses. Apocalypse World and Burned Over Suffer Harm no longer nest lists (Discord's nested-list rendering is unreliable), so the sub-list became one line.                                                          |
| 2026-12-06 | Dump taken: 4527 documents in `userData` (about 4526 channels plus the `COUNTER` doc).                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-06 | v1 migration rules: one campaign per channel (guild_id NULL); empty characters (blank name, default stats, nothing else) are skipped; blank names become "Unnamed"; values outside v2's ranges are clamped; gear and notes keep their full text; custom-move names are title-cased (v1 upper-cased them), `0d6`-style rolls become text-only, and outcomes of non-2d6 moves move into the text. The report holds counts only; the SQL stays outside the repo. |
| 2026-12-06 | Retention: migrate every v1 channel that has a game, whatever its age (4,042 campaigns, 5,340 characters in the dry run). Empty characters and unrecoverable documents are still skipped.                                                                                                                                                                                                                                                                     |
| 2026-12-06 | Migrated from the 2026-12-06 export without a fresh dump: the bot was disabled, so v1 data couldn't have changed since then.                                                                                                                                                                                                                                                                                                                                  |
| 2026-12-07 | Staying on `master` (no rename to `main`). The Mongo dumps stay (Google Drive and local) for a few months in case a migration bug needs re-running; the live Atlas database and Heroku app can be deleted. Production D1 is backed up by Time Travel plus an offline export taken at cutover.                                                                                                                                                                 |
| 2026-12-07 | Phase 7 sheet: upgrade `/character show` rather than add `/sheet`; two move menus (the game's first category, "Basic Moves", and custom moves), with `/move` for the rest; choose-a-stat moves ask for the stat inside the sheet; owner-only controls. Rolling a stat from the sheet behaves like `/roll` (no Veil spikes); moves do apply them.                                                                                                              |
| 2026-12-07 | Sheet hardening: changes from a sheet are posted publicly even from a private sheet (as `/stat` does), with Undo for numbers. The bot doesn't police XP or levels (the GM's call); visibility is the safeguard. `/move` stays one step (look up and roll) as the quick path; the sheet is the browse-then-roll path.                                                                                                                                          |
| 2026-12-07 | Notes are private everywhere (only your own private sheet shows them; `/notes` replies are private; sharing is explicit with `list share:True`). Gear stays public.                                                                                                                                                                                                                                                                                           |
