import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { AcpSessionMemory } from '../agentDriver.js';

export function fileAcpSessionMemory(root: string): AcpSessionMemory {
  const file = path.join(root, 'acp-sessions.json');

  const load = async (): Promise<Record<string, string>> => {
    try { return JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, string>; }
    catch { return {}; }
  };
  const save = async (all: Record<string, string>): Promise<void> => {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(file, JSON.stringify(all, null, 2));
  };

  return {
    get: async (key) => (await load())[key],
    set: async (key, agentSessionId) => {
      const all = await load();
      if (all[key] === agentSessionId) return;
      all[key] = agentSessionId;
      await save(all);
    },
    clear: async (key) => {
      const all = await load();
      if (!(key in all)) return;
      delete all[key];
      await save(all);
    },
  };
}
