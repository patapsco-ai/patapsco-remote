import type { Clock } from '../../core/ports.js';

/** Real wall-clock {@link Clock}. Tests substitute a fake. */
export const systemClock: Clock = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
