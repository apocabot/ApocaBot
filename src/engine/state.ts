/** Game-specific data kept on a character (characters.feature_state). */
import type { RelationState } from './relations.js';
import type { SpikeState } from './spikes.js';

export interface FeatureState {
  /** relation id → entries (see relations.ts). */
  relations?: Record<string, RelationState>;
  spikes?: SpikeState;
}
