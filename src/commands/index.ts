import { campaignCommand } from './campaign.js';
import { characterCommand } from './character.js';
import { customMoveCommand } from './customMove.js';
import { gameCommand } from './game.js';
import { makeGenerateCommand } from './generate.js';
import { gearCommand, notesCommand } from './items.js';
import { clearCommand, markCommand } from './mark.js';
import { makeMoveCommand } from './move.js';
import { relationCommands } from './relations.js';
import { makeRollCommand } from './roll.js';
import { spikeCommand } from './spike.js';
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
  markCommand,
  clearCommand,
  ...relationCommands,
  makeGenerateCommand(),
  spikeCommand,
];

export const commandsByName = new Map(commands.map((c) => [c.definition.name, c]));
