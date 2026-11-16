import { describe, expect, it } from 'vitest';
import { entryStat } from './projectEntry.js';

describe('a project path is what its parent folder lists', () => {
  const entries = [
    { name: 'README.md', type: 'file', size: 8 },
    { name: 'src', type: 'dir', size: null },
    { name: 'vendor', type: 'submodule' },
  ];
  it('a file is a file, with its size', () => { expect(entryStat(entries, 'README.md')).toEqual({ dir: false, size: 8 }); });
  it('a folder or submodule is a folder', () => {
    expect(entryStat(entries, 'src')?.dir).toBe(true);
    expect(entryStat(entries, 'vendor')?.dir).toBe(true);
  });
  it('a name the folder does not list is not found', () => { expect(entryStat(entries, 'nope')).toBeUndefined(); });
});
