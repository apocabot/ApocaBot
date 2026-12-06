/**
 * /generate: fill a template from random tables. {table} draws one entry; {a|b|c} picks one of
 * those tables at random, then draws from it. Templates and tables come from games/generators/.
 */
import type { Generator, GeneratorSet } from '../../schema/game.schema.js';
import { UserError } from '../errors.js';
import type { Rng } from './dice.js';

export function generate(set: GeneratorSet, generator: Generator, variant: string | undefined, rng: Rng): string {
  let template = generator.template;
  if (generator.variants) {
    const names = Object.keys(generator.variants);
    if (!variant || !generator.variants[variant]) {
      throw new UserError(`Pick a kind of ${generator.name.toLowerCase()}: ${names.join(', ')}.`);
    }
    template = generator.variants[variant];
  }
  const pick = <T>(list: readonly T[]): T => list[rng.die(list.length) - 1]!;
  return template!.replace(/\{([^}]+)\}/g, (_, ref: string) => pick(set.tables[pick(ref.split('|'))]!));
}
