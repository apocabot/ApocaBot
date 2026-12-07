# ApocaBot: a Discord bot for PbtA games

ApocaBot keeps character sheets, rolls moves with your stats, and looks up move text for
Powered by the Apocalypse games, right in your Discord channel. It doesn't replace your character
sheet, but it means less flipping through the book and less arithmetic at the table.

**[Add ApocaBot to your server](https://discord.com/oauth2/authorize?client_id=723981824455344180&permissions=3072&scope=bot+applications.commands)**,
then type `/` in any channel to see its commands.

Supported games:

| Game                                | Game-specific features                                          |
| ----------------------------------- | --------------------------------------------------------------- |
| Apocalypse World (2nd edition)      | Hx, harm clock                                                  |
| Burned Over (Apocalypse World hack) | Hx, harm clock                                                  |
| Dungeon World                       | Damage die, HP, level and XP                                    |
| Masks: A New Generation             | Labels, conditions, Influence, shared Team pool, Potential      |
| Monsterhearts                       | Strings, conditions, optional XP on a miss                      |
| Monster of the Week                 | Luck, harm with Unstable/Dying                                  |
| The Sprawl                          | Links, harm clock, Cred, random NPCs, drones, weapons and corps |
| The Veil                            | Emotional states with spikes, Giri, shared Prep, generators     |
| Uncharted Worlds                    | 13+ great successes                                             |
| Urban Shadows                       | Debts, faction marks, corruption                                |

### Support

Although this project is a labor of love, it's still labor. If you'd like to support ApocaBot, get
update news, and have a say in which games come next, consider
[becoming a patron](https://www.patreon.com/apocabot). Thanks!

## Getting started

1. **Pick a game for the channel:** `/game set game:Dungeon World`. Each channel (or thread) is its
   own campaign, so you can run different games in different channels.
2. **Create your character:** `/character new name:Bambino`. Every player makes their own.
3. **Set your stats:** `/stat set values:str+2 dex+1 con-1 hp 19 dam d8`. Stats you leave out keep
   their starting values.
4. **Play:** `/move` and start typing a move's name. ApocaBot shows the move, rolls it with the
   right stat, and tells you what happens on a 10+, 7–9 or miss.

Character sheets and lists are shown only to you unless you add `share:True`. Rolls are posted for
the whole table.

### Coming from the old `!` commands

ApocaBot now uses Discord's slash commands: type `/` instead of `!`. Your characters, gear, notes
and custom moves from the old bot have been carried over to the same channels; run
`/character show` to see yours. The old prefix setting (`!setprefix`) is gone because slash
commands don't need one.

| Old command                      | New command                                          |
| -------------------------------- | ---------------------------------------------------- |
| `!setgame`                       | `/game set`                                          |
| `!newcharacter`                  | `/character new`                                     |
| `!character`                     | `/character show`                                    |
| `!set` / `!shift`                | `/stat set` / `/stat shift`                          |
| `!roll`                          | `/roll`                                              |
| `!<move name>`, e.g. `!hack`     | `/move name:hack`                                    |
| `!menu`, `!command?`             | `/move` (the list filters as you type)               |
| `!gear`, `!notes`                | `/gear`, `/notes`                                    |
| `!newmove`, `!move`, `!movelist` | `/custom-move create`, `/move`, `/custom-move list`  |
| `!session`                       | `/move name:end` (games with an end-of-session move) |

## Commands

### Campaigns

- `/game set game:<game>`: start a campaign of a game in this channel. If the channel already has a
  campaign with characters, ApocaBot asks before switching (only you see the question). If the
  channel has played that game before, it offers to **continue that campaign** or start a new one.
  Switching never deletes anything.
- `/game load`: go back to a campaign this channel played before. Pick one from the list (it shows
  each campaign's game and characters); the campaign you switch away from is kept and listed too.
- `/game info`: what this channel is playing, its options, and any linked channels.
- `/game table`: every character in the campaign at a glance: who plays them, their stats, harm
  and conditions, plus the shared stats. Gear, notes and relationships stay on the sheets. Only you
  see it unless you add `share:True`. Anyone at the table can use it. In a very big campaign, the
  characters that don't fit are named at the end.
- `/game gm player:@someone`: record who runs the campaign (GM, MC, Keeper...). It's shown in
  `/game info` and `/game table`, and when switching campaigns. It's a note for the table, not a
  permission: the GM doesn't need a character, and gets no extra controls. `/game gm` on its own
  says who it is; `clear:True` removes it.
- `/game option rule:<rule> on:<true|false>`: turn an optional rule on or off, e.g. marking
  Potential (Masks) or XP (Monsterhearts) on a miss.
- `/campaign link channel:<#channel>`: play the same campaign in another channel or thread of the
  same server, with the same characters.
- `/campaign unlink`: stop playing in this channel. The campaign and its characters are kept, and
  `/game load` brings them back.

### Characters and stats

- `/character new name:<name>`: create your character. Add `replace:True` to start over.
- `/character show`: your sheet: stats, tracks, conditions, relationships, gear and notes. Use
  `player:@someone` to see theirs, or `share:True` to post it for everyone. Your own sheet has
  controls (see below).
- `/character edit`: a form with your name, every stat (one per line) and **Your moves**: the
  moves you use most, listed first on your sheet and in `/move`.
- `/character rename name:<name>`
- `/stat set values:<stats>`: set values, e.g. `str+2 dex-1 hp 19 dam d8` or `harm 2`.
- `/stat shift changes:<stats>`: add or subtract, e.g. `hp-5 xp+1`. Values stop at their limits,
  and the bot tells you when they do.
- `/mark what:<thing>` and `/clear what:<thing>`: mark or clear a condition (Masks `afraid`), a
  faction (Urban Shadows `night`), a free-text condition (Monsterhearts), or add 1 to a track
  (`xp`, `corruption`). `/clear` on a track resets it.

**Your sheet's controls.** On your own `/character show`, you can play from the sheet itself:

- **Roll a stat…** rolls it for the table.
- **± buttons** (HP ±, Hx ±, Debts ±…) open a form: `+1` or `-3` to add or subtract, `=12` to
  set, and for Hx and the like a name (and `x` to take a name off). Changes are posted for the
  table with an **Undo** button.
- **Move group…** picks Your moves, a group of the game's moves, or Custom moves; the next menu
  lists that group's moves. Choosing a move opens it on the sheet, with **Roll**, **Bonus −1 /
  +1** and **Close**. Moves where you choose a stat, or roll with someone's Hx, ask in a menu.
- **Edit gear**, **Edit notes** and **Edit sheet** open forms. Notes are private: they only show on
  your own sheet when only you can see it.

Shared stats such as Masks Team and The Veil Prep belong to the whole table: change them with
`/stat` or `/mark` like any other stat.

### Moves and dice

- `/move name:<move>`: look up a move and roll it if it rolls. Options:
  - `stat:` for moves where you choose which stat to roll
  - `bonus:` for extras like `+1`, `-2` or `+1d4`
  - `with:` to add your Hx, Strings, Links or Giri with someone (e.g. Help or Interfere)
- `/roll dice:<dice>`: roll anything: `+1`, `+str`, `1d8+2`, `2d6-1+1d4`. With no dice, rolls 2d6.
  Plain 2d6 rolls show the 10+ / 7–9 / miss result.

Roll results have a **Roll this move** or **Roll again** button. Whoever clicks it rolls with their
own character.

Rolls also update your sheet when the game says so: The Veil's spikes are counted automatically,
and with the on-a-miss option on, Masks marks Potential and Monsterhearts marks XP.

### Gear, notes and custom moves

- `/gear` and `/notes`: `list`, `add`, `remove`, `edit`, `move` (reorder) and `clear`.
- `/custom-move create`: write a move for your campaign in a form: its name, roll (e.g. `+dex`,
  `2d6+1`, or blank for no roll), text, and outcomes as lines starting `10+`, `7-9` and `6-`.
  Custom moves show up in `/move` next to the game's moves.
- `/custom-move edit`, `/custom-move delete`, `/custom-move list`

What you write is kept as plain text. Names (characters, custom moves, Hx and the like,
conditions) lose all formatting, mentions and links. Gear, notes and move text keep **bold**,
_italics_ and lists, but headings, code blocks and mentions are taken out, and links show their
address.

### Game-specific commands

These only work in games that use them:

- `/hx` (Apocalypse World, Burned Over), `/links` (The Sprawl) and `/giri` (The Veil): `add`,
  `subtract`, `set`, `remove` and `list` for your score with each character.
- `/strings` (Monsterhearts) and `/debts` (Urban Shadows): `gain`, `spend`, `remove` and `list`.
  Debts have two sides: who owes you, and who you owe.
- `/influence` (Masks): `add`, `remove` and `list`, for who has Influence over you and over whom
  you have it.
- `/spike state:<state> spikes:<0-5>` (The Veil): set a state's spikes by hand.
- `/generate what:<thing>` (The Sprawl, The Veil): random NPCs, drones, weapons and corporations.

## Fixing move text

Every game's moves live in a plain text file under [`games/`](games/), one per game. Spotted a typo
or a wrong number? You can fix it without any programming: see [games/README.md](games/README.md).

## Running your own copy

ApocaBot runs on [Cloudflare Workers](https://workers.cloudflare.com/) with a
[D1](https://developers.cloudflare.com/d1/) database; the free plan is enough for a few servers.
You need Node 22 or newer, a Cloudflare account and a Discord application.

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an
   application. Note its application ID and public key, and get a bot token (Bot → Reset Token).
2. `npm install`, then copy `.dev.vars.example` to `.dev.vars` and fill it in.
3. `npx wrangler d1 create <name>`, and put the database name and ID in `wrangler.jsonc`.
4. `npm run db:migrate:dev` to create the tables, then `npm run deploy`.
5. `npx wrangler secret put DISCORD_PUBLIC_KEY` with your app's public key.
6. In the Developer Portal, set the Interactions Endpoint URL to your Worker's address plus
   `/interactions`.
7. `npm run register:dev` registers the commands in the server in `DISCORD_DEV_GUILD_ID` (instant);
   `npm run register:global` registers them everywhere.

For development (tests, layout, conventions), see [CLAUDE.md](CLAUDE.md) and [PLAN.md](PLAN.md).
`npm run check` runs everything CI runs.

## Credits

ApocaBot's code is released under the [MIT License](LICENSE). Game text in `games/` (moves and
other rules text) belongs to the games' authors and publishers and is not covered by it; Dungeon
World's text is CC-BY 3.0.

The games belong to their authors and publishers:

- _Apocalypse World_ by D. Vincent Baker and Meguey Baker
- _Dungeon World_ by Sage LaTorra and Adam Koebel (CC-BY 3.0), with moves from _The Perilous Wilds_
  by Jason Lutes
- _Masks: A New Generation_ by Brendan Conway (Magpie Games)
- _Monsterhearts_ by Avery Alder
- _Monster of the Week_ by Michael Sands
- _The Sprawl_ by Hamish Cameron
- _The Veil_ by Fraser Simons
- _Uncharted Worlds_ by Sean Gomes
- _Urban Shadows_ by Andrew Medeiros and Mark Diaz Truman (Magpie Games)
- _Burned Over_, a hack of _Apocalypse World_

## Acknowledgments

Special thanks to the friends and developers who inspired and helped this project:

- https://github.com/evanfeenstra
- https://github.com/brandonjackson
- https://github.com/dyerw
- https://github.com/duanbailey
- Ben Bradford (https://github.com/bzbradford), for the 2026 rebuild
- Tam
- Dobsonfly
- Janilyn
- Rezart
- AdriaticTitan45
- Luinger
- All our supporters on Patreon
- And many more...
