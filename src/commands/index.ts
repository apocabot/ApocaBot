import { campaignCommand } from './campaign.js';
import { characterCommand } from './character.js';
import { customMoveCommand } from './customMove.js';
import { gameCommand } from './game.js';
import { gearCommand, notesCommand } from './items.js';
import { makeMoveCommand } from './move.js';
import { makeRollCommand } from './roll.js';
import { statCommand } from './stat.js';
import type { Command } from './types.js';

export const commands: Command[] = [
  gameCommand,
  campaignCommand,
  characterCommand,
  statCommand,
  makeMoveCommand(),
  makeRollCommand(),
  gearCommand,
  notesCommand,
  customMoveCommand,
];

export const commandsByName = new Map(commands.map((c) => [c.definition.name, c]));
