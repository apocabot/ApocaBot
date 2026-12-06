import { characterCommand } from './character.js';
import { gameCommand } from './game.js';
import { makeMoveCommand } from './move.js';
import { makeRollCommand } from './roll.js';
import { statCommand } from './stat.js';
import type { Command } from './types.js';

export const commands: Command[] = [gameCommand, characterCommand, statCommand, makeMoveCommand(), makeRollCommand()];

export const commandsByName = new Map(commands.map((c) => [c.definition.name, c]));
