export const WS = {
  ping: 'patapscoRemote.workspace.ping',
  host: 'patapscoRemote.workspace.host',
} as const;

export const UI = {
  hostBinary: 'patapscoRemote.ui.hostBinary',
} as const;

export interface Pong {
  version: string;
  /** The first 12 hex of its bundle's sha256: builds share a version, a stale one does not share this. */
  build?: string;
  remote: string;
  hostname: string;
  roots: string[];
}
