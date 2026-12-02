import type { ZipTiesClient, ZtDeployment } from './api.js';
import { HostFeed, hostTransport } from './hostTransport.js';

export type Feed = Pick<HostFeed, 'open' | 'onState' | 'snapshot' | 'subscribe' | 'close'>;

const feeds = new Map<string, Feed>();

/** The feed for a server, shared by the tree, the chat and any group panel; the host keeps one socket per server. */
export function feedFor(client: ZipTiesClient): Feed {
  const host = hostTransport();
  if (!host) throw new Error('zip-ties-client is not running');
  let feed = feeds.get(client.key);
  if (!feed) {
    feed = new HostFeed(host, client.serverUrl);
    feeds.set(client.key, feed);
  }
  return feed;
}

const following = new Map<string, { stop: () => void; changed: Set<() => void> }>();

/** A server's agents from its feed once the feed streams them, REST until then; `onChange` runs on every snapshot. */
export async function deploymentsOf(client: ZipTiesClient, onChange?: () => void): Promise<ZtDeployment[]> {
  const feed = feedFor(client);
  let f = following.get(client.key);
  if (!f) {
    const changed = new Set<() => void>();
    f = { changed, stop: feed.subscribe('deployments', () => { for (const cb of changed) cb(); }) };
    following.set(client.key, f);
  }
  if (onChange) f.changed.add(onChange);
  return (feed.snapshot('deployments') as ZtDeployment[] | undefined) ?? client.deployments();
}
