import { makeRollCommand } from './roll.js';
import type { Command } from './types.js';

export const commands: Command[] = [makeRollCommand()];

export const commandsByName = new Map(commands.map((c) => [c.definition.name, c]));
