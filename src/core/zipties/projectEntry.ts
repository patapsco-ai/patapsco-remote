/** A repository path's type and size, from its parent folder's listing (the tree route answers a file's path too). */
export function entryStat(entries: Array<{ name: string; type: string; size?: number | null }>, name: string): { dir: boolean; size: number } | undefined {
  const e = entries.find((x) => x.name === name);
  if (!e) return undefined;
  return { dir: e.type === 'dir' || e.type === 'submodule', size: e.size ?? 0 };
}
