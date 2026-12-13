import type { Kind } from './settings';
export const OWNED = '[data-ft-owned]';
export const X_POST = 'article[data-testid="tweet"],[data-navigation-stop] > article';
const X_MODERN_TEXT = '[data-navigation-stop] > article div[dir="auto"].whitespace-pre-wrap:is(.text-body,.text-lead)';
export const X_POST_TEXT = `[data-testid="tweetText"],${X_MODERN_TEXT}`;
// X drops lang when it swaps the original for its own translation.
export function isNativeXTranslation(element: HTMLElement): boolean {
  return !element.lang && element.matches(X_MODERN_TEXT)
    && !!element.previousElementSibling?.querySelector('[data-icon="icon-logo-grok"]')
    && !!element.previousElementSibling.querySelector('button');
}
const X_ARTICLE = '[data-testid="twitterArticleRichTextView"],[data-testid="longformRichTextComponent"]';
const X_ARTICLE_BLOCK = '[data-block="true"],p,h1,h2,h3,h4,h5,h6,li,blockquote';
const RULES: ReadonlyArray<readonly [Kind, string]> = [
  ['title', 'shreddit-post [slot="title"], shreddit-post h1, .thing.link > .entry a.title, [data-testid="post-container"] [data-adclicklocation="title"] h3'],
  ['title', '[data-testid="search-post-with-content-preview"] [data-testid="post-title-text"]'],
  // Current Reddit card and compact feeds use more than one title-link shape.
  ['title', 'shreddit-post a[id^="post-title"], shreddit-post [data-testid="post-title-text"], [data-testid="post-container"] a[id^="post-title"], [data-testid="post-container"] a[data-testid="post-title"]'],
  ['title', '[data-testid="twitterArticleTitle"], [data-testid="twitter-article-title"]'],
  // Observe article blocks separately: a whole-article owner starts every
  // paragraph at once and rebuilds the entire document on each partial result.
  ['body', `${X_POST_TEXT}, :is(${X_ARTICLE}) :is(${X_ARTICLE_BLOCK}), :is(${X_ARTICLE}):not(:has(:is(${X_ARTICLE_BLOCK})))`],
  ['body', 'shreddit-post [slot="text-body"], shreddit-post [id$="-post-rtjson-content"], .thing.link > .entry .usertext-body > .md, [data-testid="post-container"] [data-click-id="text"]'],
  ['body', '[data-testid="search-post-with-content-preview"] [data-testid="sdui-post-unit"] > search-telemetry-tracker > a:not([data-testid])'],
  ['comment', 'shreddit-comment [slot="comment"], .thing.comment > .entry .usertext-body > .md, [data-testid="comment"]'],
];
const EXCLUDE = `${OWNED},[data-image-insight-host],textarea,input,[contenteditable]:not([contenteditable="false"]),[slot="credit-bar"],shreddit-ad-post`;
export function contentSelector(kind: Kind): string { return RULES.filter(([value]) => value === kind).map(([, selector]) => selector).join(','); }
/** Reddit may navigate from / to /best, /hot, /new, /top or /rising when changing the home feed sort. */
export function isRedditHomeFeedRoute(pathname = location.pathname, hostname = location.hostname): boolean {
  if (!/(^|\.)reddit\.com$/i.test(hostname)) return false;
  const path = pathname.replace(/\/+$/, '') || '/';
  return path === '/' || /^\/(?:best|hot|new|top|rising|popular|all)$/i.test(path);
}
/** Restrict the new toggle to Reddit home and community listing routes. */
export function isRedditFeedRoute(pathname = location.pathname, hostname = location.hostname): boolean {
  if (isRedditHomeFeedRoute(pathname, hostname)) return true;
  if (!/(^|\.)reddit\.com$/i.test(hostname)) return false;
  const path = pathname.replace(/\/+$/, '') || '/';
  return /^\/r\/[^/]+(?:\/(?:best|hot|new|top|rising|controversial))?$/i.test(path);
}
export function isRedditFeedTitle(element: HTMLElement): boolean {
  return isRedditFeedRoute() && !!element.closest('shreddit-post,.thing.link,[data-testid="post-container"]');
}
/** Preserve native browser navigation for translated feed titles, but never clone unsafe URLs. */
export function feedTitleLink(element: HTMLElement): HTMLAnchorElement | null {
  const owner = element.closest('shreddit-post,.thing.link,[data-testid="post-container"]');
  const link = (element.closest('a') || element.querySelector('a[href*="/comments/"]')
    || owner?.querySelector('a[slot="title"],a[id^="post-title"],a[data-testid="post-title"],a.title')) as Element | null;
  if (!(link instanceof HTMLAnchorElement)) return null;
  const href = link.getAttribute('href');
  if (!href) return null;
  try {
    const url = new URL(href, location.href);
    if (url.origin !== new URL(location.href).origin || !/\/comments\/[a-z0-9]+/i.test(url.pathname)) return null;
    return link;
  } catch { return null; }
}
/** A text node can arrive after its empty content container was first scanned. */
export function closestContent(target: Element): Element | null {
  for (const [, selector] of RULES) {
    const content = target.closest(selector);
    if (content) return content;
  }
  return null;
}
export interface Candidate { element: HTMLElement; kind: Kind }
export function discover(root: ParentNode): Candidate[] {
  const found = new Map<HTMLElement, Kind>();
  for (const [kind, selector] of RULES) {
    const elements = [...root.querySelectorAll<HTMLElement>(selector)];
    if (root instanceof HTMLElement && root.matches(selector)) elements.unshift(root);
    for (const element of elements) {
      // Slotted feed wrappers have no layout box and would protect the entire title link.
      const titleLink = kind === 'title' && element.matches('shreddit-post [slot="title"]')
        ? element.querySelector<HTMLElement>('a[slot="title"],a[id^="post-title"],a[data-testid="post-title-text"]') : null;
      const candidate = titleLink ?? element;
      if (!candidate.closest(EXCLUDE)) found.set(candidate, kind);
    }
  }
  // Prefer outer content owner when two supported selectors match the same text.
  return [...found].filter(([element]) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) if (found.has(parent)) return false;
    return true;
  })
    .map(([element, kind]) => ({ element, kind }));
}
export function isReadable(element: HTMLElement, checkLayout = true): boolean {
  if (!element.isConnected || element.closest('[data-ft-duplicate],[hidden],[aria-hidden="true"],.collapsed,shreddit-comment[collapsed]:not([collapsed="false"]),shreddit-comment[aria-expanded="false"],details:not([open])')) return false;
  return !checkLayout || element.getClientRects().length > 0;
}
// Clone through an allowlist: never copy host handlers, custom elements, IDs or interactive controls.
export function sourceSnapshot(element: HTMLElement, origins?: Map<Node, HTMLElement>): HTMLDivElement {
  const result = element.ownerDocument.createElement('div');
  const skip = `${EXCLUDE},[hidden],[aria-hidden="true"],script,style,button,select,form,svg,img,video,audio,iframe,[slot="post-media-container"],[slot="post-media"],[data-click-id="media"],shreddit-player,reddit-video-player,shreddit-gallery`;
  const allowed = new Set(['p', 'br', 'ul', 'ol', 'li', 'blockquote', 'strong', 'em', 'b', 'i', 's', 'pre', 'code', 'kbd', 'samp', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'tbody', 'tr', 'td', 'th']);
  function visit(node: Node, parent: Node): void {
    if (node.nodeType === Node.TEXT_NODE) { parent.appendChild(element.ownerDocument.createTextNode(node.textContent ?? '')); return; }
    if (!(node instanceof Element) || node.matches(skip)) return;
    const tag = node.localName;
    let clone: HTMLElement | null = null;
    if (tag === 'a') {
      const href = node.getAttribute('href');
      if (href) {
        try {
          const url = new URL(href, element.ownerDocument.baseURI);
          if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
            clone = element.ownerDocument.createElement('a');
            clone.setAttribute('href', url.href); clone.setAttribute('rel', 'noopener noreferrer');
            // Link text can contain aria-hidden spans used only for visual display on X.
            const source = node.cloneNode(true) as Element;
            source.querySelectorAll(OWNED).forEach(owned => owned.remove());
            const label = (source.textContent || '').trim();
            // Image-only links have no translatable label and leave an empty card.
            if (!label) return;
            clone.textContent = label;
            clone.setAttribute('title', url.href);
            parent.appendChild(clone);
            origins?.set(clone, node as HTMLElement);
            return;
          }
        } catch { /* invalid link becomes plain text */ }
      }
    } else if (allowed.has(tag)) clone = element.ownerDocument.createElement(tag);
    // Draft.js renders article paragraphs as divs. Keep their boundaries and
    // origin mapping so inline translations follow the corresponding block.
    else if (tag === 'div' && node.matches('[data-block="true"],.public-DraftStyleDefault-block')
      && element.closest('[data-testid="twitterArticleRichTextView"],[data-testid="longformRichTextComponent"]')) {
      clone = element.ownerDocument.createElement('div');
    }
    if (clone) { parent.appendChild(clone); origins?.set(clone, node as HTMLElement); }
    for (const child of node.childNodes) visit(child, clone ?? parent);
  }
  for (const child of element.childNodes) visit(child, result);
  // Media is deliberately omitted above; discard its now-empty paragraph/list
  // wrappers too, before section paths and translation placeholders are created.
  for (const block of [...result.querySelectorAll('p,blockquote,ul,ol,h1,h2,h3,h4,h5,h6')].reverse()) {
    if (!(block.textContent ?? '').trim() && !block.querySelector('pre,code,kbd,samp') && !block.closest('pre,code,kbd,samp')) block.remove();
  }
  while (result.lastChild && (result.lastChild instanceof Text && !result.lastChild.data.trim()
    || result.lastChild instanceof Element && result.lastChild.matches('br'))) result.lastChild.remove();
  return result;
}
export function contentIdentity(element: HTMLElement): string {
  const tweet = element.closest(X_POST);
  if (tweet) {
    const link = tweet.querySelector('time')?.closest('a')
      ?? tweet.querySelector('a[id$="-time"][href*="/status/"],a[aria-current="page"][href*="/status/"]');
    const href = link?.getAttribute('href') ?? '';
    const id = /\/status\/(\d+)(?:[/?#]|$)/.exec(href)?.[1];
    if (id) return `x:status:${id}`;
    if (href) return href;
  }
  // The expanded Article reader has no tweet/time owner. Its route carries
  // the same ID as the normal status view; retain the existing cache namespace.
  if (element.closest('[data-testid="twitterArticleReadView"],[data-testid="twitterArticleTitle"],[data-testid="twitter-article-title"],[data-testid="twitterArticleRichTextView"],[data-testid="longformRichTextComponent"]')
    && /(^|\.)(x|twitter)\.com$/.test(location.hostname)) {
    const id = /^\/[^/]+\/(?:status|article)\/(\d+)(?:\/|$)/.exec(location.pathname)?.[1];
    if (id) return `x:status:${id}`;
  }
  const owner = element.closest<HTMLElement>('shreddit-comment,shreddit-post,.thing,[data-testid="post-container"],[data-testid="search-post-with-content-preview"],[data-testid="comment"]');
  if (!owner) return '';
  // Comments use a different namespace from posts.
  const comment = owner.matches('shreddit-comment,.thing.comment,[data-testid="comment"]');
  const prefix = comment ? 't1_' : 't3_';
  for (const name of ['thingid', 'data-fullname', 'post-id', 'data-post-id', 'id']) {
    const value = owner.getAttribute(name)?.trim() ?? '';
    const match = /^t([13])_([a-z0-9]+)$/i.exec(value);
    if (match && match[1] === (comment ? '1' : '3')) return prefix + match[2]!.toLowerCase();
    // Only typed post-id attributes may contain a bare post ID.
    if (!comment && (name === 'post-id' || name === 'data-post-id') && /^[a-z0-9]+$/i.test(value)) return 't3_' + value.toLowerCase();
  }
  if (comment) return owner.getAttribute('id') ?? '';
  // A virtualized feed card and its detail view can have unrelated DOM IDs.
  // Use the canonical Reddit permalink as a fallback, never an ephemeral wrapper.
  const urls = [
    owner.getAttribute('permalink'), owner.getAttribute('content-href'),
    element.closest('a')?.getAttribute('href'),
    ...[...owner.querySelectorAll<HTMLAnchorElement>(
      'a[slot="title"][href],a[id^="post-title"][href],a[data-testid="post-title-text"][href],a[data-testid="post-title"][href],a.title[href],a[href*="/comments/"]'
    )].map(link => link.getAttribute('href')),
  ];
  for (const href of urls) {
    if (!href) continue;
    try {
      const url = new URL(href, location.href);
      if (!/(^|\.)reddit\.com$/i.test(url.hostname)) continue;
      const match = /\/comments\/([a-z0-9]+)(?:\/|$)/i.exec(url.pathname);
      if (match) return 't3_' + match[1]!.toLowerCase();
    } catch { /* Ignore invalid or unrelated links. */ }
  }
  return '';
}
