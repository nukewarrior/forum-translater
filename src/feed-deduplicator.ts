import { OWNED } from './reddit';
const POST = 'shreddit-post,.thing.link,[data-testid="post-container"]';
const IDENTITY_ATTRIBUTES = new Set(['post-id', 'id', 'data-fullname', 'permalink', 'content-href']);
const MARKER = 'data-ft-duplicate';
export class FeedDeduplicator {
  private hidden = new Set<HTMLElement>();
  affectsFeed(record: MutationRecord): boolean {
    if (record.type === 'attributes' && record.target instanceof Element) {
      if (record.attributeName === 'href') return !!record.target.closest(POST);
      if (record.attributeName === 'class') return record.target.matches('.thing,.link,[data-ft-duplicate]');
      if (record.attributeName === 'data-testid') return true;
      return IDENTITY_ATTRIBUTES.has(record.attributeName ?? '') && record.target.matches(POST);
    }
    if (record.type !== 'childList') return false;
    const selector = POST + ',a[href*="/comments/"],main';
    return [...record.addedNodes, ...record.removedNodes].some(node =>
      node instanceof Element && (node.matches(selector) || !!node.querySelector(selector)));
  }
  reconcile(): void {
    if (!/(^|\.)reddit\.com$/.test(location.hostname) || /\/comments\//.test(location.pathname)) { this.reset(); return; }
    const seen = new Set<string>();
    const duplicates = new Set<HTMLElement>();
    for (const post of (document.querySelector('main') ?? document.body).querySelectorAll<HTMLElement>(POST)) {
      if (post.closest(OWNED)) continue;
      const id = [post.getAttribute('post-id'), post.getAttribute('id'), post.getAttribute('data-fullname')].find(value => /^t3_[a-z0-9]+$/i.test(value ?? ''));
      const permalink = post.getAttribute('permalink') ?? post.getAttribute('content-href') ?? post.querySelector<HTMLAnchorElement>('a[href*="/comments/"]')?.getAttribute('href') ?? '';
      const key = id?.slice(3) ?? permalink.match(/\/comments\/([a-z0-9]+)(?:\/|$)/i)?.[1];
      if (!key) continue;
      if (seen.has(key)) duplicates.add(post); else seen.add(key);
    }
    for (const post of this.hidden) if (!duplicates.has(post)) post.removeAttribute(MARKER);
    for (const post of duplicates) post.setAttribute(MARKER, '');
    this.hidden = duplicates;
  }
  reset(): void { for (const post of this.hidden) post.removeAttribute(MARKER); this.hidden.clear(); }
}
