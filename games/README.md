# Game files

Each file here is one game: its stats, move categories and moves. Fixing a typo or wording in a
move is a one-line change in a file like `dungeon-world.yaml`; no programming needed.

## Editing on GitHub

1. Open the game's file and click the pencil icon.
2. Change the text. Keep the indentation (spaces at the start of lines) as it is.
3. Propose the change. CI checks the file and tells you the line of any problem.

## The fields of a move

```yaml
- id: hack-and-slash # internal name; don't change it (saved data may refer to it)
  name: Hack and Slash # what players see
  aliases: [hack, slash] # extra words that find this move in /move
  category: basic # one of the ids under categories:
  text: When you attack an enemy in melee, roll +STR.
  roll: str # see "How moves roll"
  outcomes:
    hit: On a 10+, ... # 10 or more
    partial: On a 7–9, ... # 7 to 9
    miss: On a 6-, ... # 6 or less
    critical: On a 12+, ... # optional
```

For text that spans several lines, use `|-` and indent the lines under it:

```yaml
text: |-
  When you closely study a situation or person, roll +WIS. You may ask:
  - What happened here recently?
  - What is about to happen?
```

If a line contains `: ` (colon and space) or starts with a special character such as `*`, `-`,
`[` or `"`, put it under `|-` as above, or wrap it in double quotes.

## How moves roll

| `roll:`            | Meaning                                                      |
| ------------------ | ------------------------------------------------------------ |
| _(none)_           | A text-only move                                             |
| `str`              | 2d6 + that stat                                              |
| `choose`           | 2d6 + a stat the player picks                                |
| `{ choose: group }` | 2d6 + a stat the player picks from stats with that `group` |
| `plain`            | 2d6 + an optional bonus only                                 |
| `{ dice: dam }`    | A dice expression (a die stat, `1d6`, ...) with no outcomes  |

The full reference, including stat types, is `schema/game.schema.ts`. To check a file locally,
run `npm run build:games`.
