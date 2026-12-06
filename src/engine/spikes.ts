/**
 * The Veil's spiked states. Each emotional state (modifier stats with group "state") collects spikes
 * as it's rolled. At 5 the state is spiked (locked):
 *   - rolling the spiked state gives a flat +1 instead of its value and removes a spike; at 0 the
 *     spike is alleviated;
 *   - rolling any other state gives a flat -2, alleviates the spike (its spikes reset to 0), and the
 *     rolled state gains a spike as usual.
 * State lives in the character's feature_state.spikes.
 */
import type { Game } from '../../schema/game.schema.js';
import type { Term } from './dice.js';

export const MAX_SPIKES = 5;

export interface SpikeState {
  spikes: Record<string, number>;
  /** The spiked (locked) state, if any. */
  locked?: string;
}

export const emptySpikes = (): SpikeState => ({ spikes: {} });

export function isState(game: Game, statId: string): boolean {
  return (
    game.features.includes('spikes') &&
    game.stats.some((s) => s.id === statId && s.type === 'modifier' && s.group === 'state')
  );
}

const label = (game: Game, id: string) => game.stats.find((s) => s.id === id)?.label ?? id;

export interface SpikeOutcome {
  terms: Term[];
  state: SpikeState;
  notes: string[];
}

/**
 * Applies the spike rules to the first state term in a roll. Returns the terms to roll (the
 * state term may become a flat modifier), the new spike state and notes for the player.
 */
export function applySpikes(game: Game, terms: Term[], current: SpikeState | undefined): SpikeOutcome | undefined {
  const index = terms.findIndex((t) => t.kind === 'stat' && isState(game, t.name));
  if (index === -1) return undefined;
  const rolled = (terms[index] as Extract<Term, { kind: 'stat' }>).name;
  const state: SpikeState = {
    spikes: { ...(current?.spikes ?? {}) },
    ...(current?.locked ? { locked: current.locked } : {}),
  };
  const notes: string[] = [];
  const out = [...terms];
  const gain = (id: string) => {
    state.spikes[id] = Math.min(MAX_SPIKES, (state.spikes[id] ?? 0) + 1);
    if (state.spikes[id] === MAX_SPIKES && !state.locked) {
      state.locked = id;
      notes.push(`Your ${label(game, id)} state is now spiked!`);
    }
  };

  if (!state.locked) {
    gain(rolled);
  } else if (state.locked === rolled) {
    out[index] = { kind: 'mod', sign: 1, value: 1, label: `Spiked ${label(game, rolled)}` };
    state.spikes[rolled] = Math.max(0, (state.spikes[rolled] ?? 0) - 1);
    if (state.spikes[rolled] === 0) {
      delete state.locked;
      notes.push(`Your ${label(game, rolled)} spike is alleviated.`);
    }
  } else {
    const was = state.locked;
    out[index] = {
      kind: 'mod',
      sign: -1,
      value: 2,
      label: `${label(game, rolled)} while ${label(game, was)} is spiked`,
    };
    state.spikes[was] = 0;
    delete state.locked;
    notes.push(`Your ${label(game, was)} spike is alleviated.`);
    gain(rolled);
  }
  return { terms: out, state, notes };
}

/** /spike: set a state's spikes directly. Setting 5 spikes the state and 0 alleviates it (v1 did neither). */
export function setSpikes(current: SpikeState | undefined, stateId: string, value: number): SpikeState {
  const state: SpikeState = {
    spikes: { ...(current?.spikes ?? {}) },
    ...(current?.locked ? { locked: current.locked } : {}),
  };
  state.spikes[stateId] = Math.max(0, Math.min(MAX_SPIKES, value));
  if (state.spikes[stateId] === MAX_SPIKES && !state.locked) state.locked = stateId;
  if (state.locked === stateId && state.spikes[stateId] === 0) delete state.locked;
  return state;
}

/** "•••" for a state's spikes, with "spiked" when locked. */
export function spikeMarker(state: SpikeState | undefined, stateId: string): string {
  const n = state?.spikes[stateId] ?? 0;
  if (!n) return '';
  return ` ${'•'.repeat(n)}${state?.locked === stateId ? ' (spiked)' : ''}`;
}
