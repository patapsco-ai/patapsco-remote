import { debug, info, warn, error } from '../../log.js';
import type { Logger } from '../../core/ports.js';

/** {@link Logger} backed by the extension's "Patapsco Remote" output channel. */
export const coreLogger: Logger = { debug, info, warn, error };
