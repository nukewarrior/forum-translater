import type { AiProfile } from '../settings';
import { isXSite } from '../site-storage';

const sessions = new WeakMap<AiProfile, { route: string; header: string }>();

function pageLabel(host: string, path: string): string {
  if (isXSite(host)) {
    const post = /^\/([a-zA-Z0-9_]{1,15})\/status\/\d+/.exec(path);
    if (post && post[1] !== 'i') return 'X · 推文详情 · @' + post[1];
    if (/^\/i\/(?:web\/)?status\//.test(path)) return 'X · 推文详情';
    if (/^\/search\/?$/.test(path)) return 'X · 搜索';
    if (/^\/explore(?:\/|$)/.test(path)) return 'X · 探索';
    if (/^\/(?:home\/?)?$/.test(path)) return 'X · 首页推荐';
    return 'X · 页面翻译';
  }
  const community = /^\/r\/([a-zA-Z0-9_]{1,32})(?:\/|$)/.exec(path)?.[1];
  const suffix = community ? ' · r/' + community : '';
  if (/^\/(?:r\/[^/]+\/)?comments\//.test(path)) return 'Reddit · 帖子详情' + suffix;
  if (/^\/(?:r\/[^/]+\/)?search\/?$/.test(path)) return 'Reddit · 搜索' + suffix;
  return community ? 'Reddit · 社区' + suffix : 'Reddit · 首页推荐';
}

export function magpieSession(ai: AiProfile): string | undefined {
  if (ai.magpieSession !== true) return;
  const { href, hostname, pathname } = location;
  const current = sessions.get(ai);
  if (current?.route === href) return current.header;
  const time = new Date().toTimeString().slice(0, 5);
  const title = pageLabel(hostname, pathname) + ' · ' + time + ' · ' + crypto.randomUUID().slice(0, 8);
  // Tampermonkey passes headers through ByteString. Preserve the UTF-8 bytes for Magpie.
  const header = String.fromCharCode(...new TextEncoder().encode(title));
  sessions.set(ai, { route: href, header });
  return header;
}
