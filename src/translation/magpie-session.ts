import type { AiProfile } from '../settings';
import { isXSite } from '../site-storage';

const sessions = new WeakMap<AiProfile, { route: string; header: string }>();

function pageLabel(host: string, path: string): string {
  if (isXSite(host)) {
    const post = /^\/([a-zA-Z0-9_]{1,15})\/status\/\d+/.exec(path);
    if (post && post[1] !== 'i') return 'X / Post / @' + post[1];
    if (/^\/i\/(?:web\/)?status\//.test(path)) return 'X / Post';
    if (/^\/search\/?$/.test(path)) return 'X / Search';
    if (/^\/explore(?:\/|$)/.test(path)) return 'X / Explore';
    if (/^\/(?:home\/?)?$/.test(path)) return 'X / Home';
    return 'X / Page';
  }
  const community = /^\/r\/([a-zA-Z0-9_]{1,32})(?:\/|$)/.exec(path)?.[1];
  const suffix = community ? ' / r/' + community : '';
  if (/^\/(?:r\/[^/]+\/)?comments\//.test(path)) return 'Reddit / Post' + suffix;
  if (/^\/(?:r\/[^/]+\/)?search\/?$/.test(path)) return 'Reddit / Search' + suffix;
  return community ? 'Reddit / Community' + suffix : 'Reddit / Home';
}

export function magpieSession(ai: AiProfile): string {
  const { href, hostname, pathname } = location;
  const current = sessions.get(ai);
  if (current?.route === href) return current.header;
  const time = new Date().toTimeString().slice(0, 5);
  // WorkBuddy rejects non-ASCII header values forwarded by Magpie.
  const header = pageLabel(hostname, pathname) + ' / ' + time + ' / ' + crypto.randomUUID().slice(0, 8);
  sessions.set(ai, { route: href, header });
  return header;
}
