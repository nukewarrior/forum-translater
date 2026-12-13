import { withTranslationRetry } from './retry';
import { TRANSLATION_PROMPT_VERSION } from './translation-prompt';
import { normalizeAiBaseUrl, type Settings } from '../settings';
import { siteKey } from '../site-storage';
import { TranslationQuotaGate, type TranslationTaskPriority } from './translation-task-manager';
import { TranslationWorkerController } from './worker-controller';
export { splitText } from './worker-controller';
import { cacheHit, measureRequest } from './metrics';
import type { TranslationContext } from './ai';
import { translate } from './provider';
import { translationBlockNeedsTranslation, translationTextFingerprint } from './translation-text';
interface CacheEntry { text: string; expires: number }
const TTL = 30 * 86400000;
// Bound by characters as well as entries, including unusually long translations.
export class TranslationCache {
  private readonly key = siteKey('translations:v1');
  private values = new Map<string, CacheEntry>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly generationKey = this.key + ':generation';
  private generation = GM_getValue<number>(this.generationKey, 0);
  private dirty = new Set<string>();
  constructor() { this.reload(); }
  private reload(): void {
    const stored: unknown = GM_getValue(this.key, []);
    this.values.clear();
    if (Array.isArray(stored)) for (const item of stored) {
      if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
      const entry = item[1] as Partial<CacheEntry> | null;
      if (entry && typeof entry.text === 'string' && typeof entry.expires === 'number' && entry.expires > Date.now()) this.values.set(item[0], { text: entry.text, expires: entry.expires });
    }
    this.trim();
  }
  syncGeneration(): number {
    const current = GM_getValue<number>(this.generationKey, 0);
    if (current !== this.generation) {
      this.generation = current;
      this.dirty.clear();
      this.reload();
    }
    return current;
  }
  get(key: string): string | undefined {
    this.syncGeneration();
    const item = this.values.get(key);
    if (!item) return;
    if (item.expires <= Date.now()) { this.values.delete(key); return; }
    this.values.delete(key); this.values.set(key, item);
    cacheHit('translation');
    return item.text;
  }
  matching(prefix: string): [string, string][] {
    return [...this.values].filter(([key, entry]) => key.startsWith(prefix) && entry.expires > Date.now())
      .map(([key, entry]) => [key, entry.text]);
  }
  set(key: string, text: string, generation?: number): void {
    const current = this.syncGeneration();
    if (generation !== undefined && generation !== current) return;
    this.dirty.add(key);
    this.values.delete(key); this.values.set(key, { text, expires: Date.now() + TTL }); this.trim();
    this.timer ??= setTimeout(() => this.flush(), 600);
  }
  private trim(): void {
    let size = [...this.values].reduce((sum, [key, entry]) => sum + key.length + entry.text.length, 0);
    for (const [key, entry] of this.values) {
      if (this.values.size <= 500 && size <= 500000) break;
      this.values.delete(key); this.dirty.delete(key); size -= key.length + entry.text.length;
    }
  }
  clear(): void {
    clearTimeout(this.timer); this.timer = undefined;
    this.values.clear(); this.dirty.clear();
    GM_setValue(this.key, []);
    this.generation = GM_getValue<number>(this.generationKey, 0) + 1;
    GM_setValue(this.generationKey, this.generation);
  }
  flush(): void {
    clearTimeout(this.timer); this.timer = undefined;
    this.syncGeneration();
    if (!this.dirty.size) return;
    // A tab owns only its new entries. Merge them into the latest site snapshot.
    const changed = [...this.values].filter(([key]) => this.dirty.has(key));
    this.reload();
    for (const [key, entry] of changed) {
      this.values.delete(key); this.values.set(key, entry); this.dirty.add(key);
    }
    this.trim();
    try { GM_setValue(this.key, [...this.values]); this.dirty.clear(); }
    catch { /* Keep pending entries for the next flush if storage is full. */ }
  }
}
export class TranslationService {
  private aiInflight = new Map<string, { controller: AbortController; promise: Promise<string>; partial?: string }>();
  private foregroundOwner: string | undefined;
  setForeground(owner?: string): void { this.foregroundOwner = owner; this.worker.batcher.setForeground(owner ? this.pendingKeys.get(owner) ?? [] : []); }
  private partialListeners = new Map<string, Set<(text: string) => void>>();
  worker: TranslationWorkerController;
  get tasks(): TranslationWorkerController['tasks'] { return this.worker.tasks; }
  private priorities = new Map<string, TranslationTaskPriority>();
  private pendingKeys = new Map<string, Set<string>>();
  constructor(readonly settings: Settings, readonly cache: TranslationCache, private readonly quota = new TranslationQuotaGate()) {
    this.worker = new TranslationWorkerController(settings.ai, quota);
  }
  promote(owner: string, priority: 'visible' | 'interactive'): void {
    this.priorities.set(owner, priority);
    for (const key of this.pendingKeys.get(owner) ?? []) { this.tasks.promote(key, priority); this.worker.batcher.promote(key, priority); }
  }
  deprioritize(owner: string): void {
    this.priorities.set(owner, 'prefetch');
    for (const key of this.pendingKeys.get(owner) ?? []) {
      if ([...this.pendingKeys].some(([other, keys]) => other !== owner && keys.has(key) && this.priorities.get(other) !== 'prefetch')) continue;
      this.tasks.deprioritize(key); this.worker.batcher.deprioritize(key);
    }
  }
  release(owner: string): void { this.deprioritize(owner); this.worker.release(owner); this.priorities.delete(owner); this.pendingKeys.delete(owner); }
  status(owner: string): string {
    const states = [...(this.pendingKeys.get(owner) ?? [])].map(key => this.settings.provider === 'ai' ? this.worker.batcher.status(key) : this.tasks.status(key)).filter(Boolean);
    return [...new Set(states)].join('；') || '准备翻译';
  }
  async section(text: string, owner: string, priority: TranslationTaskPriority, signal: AbortSignal, onPartial?: (text: string) => void, context?: TranslationContext): Promise<string> {
    const metric = measureRequest('section', { provider: this.settings.provider, priority });
    let success = false;
    try {
      const value = await this.translateSection(text, owner, priority, signal, partial => {
        if (partial.trim()) metric.content();
        onPartial?.(partial);
      }, context);
      if (value.trim()) metric.content();
      success = true; return value;
    } finally { metric.finish(success); }
  }
  private async translateSection(text: string, owner: string, priority: TranslationTaskPriority, signal: AbortSignal, onPartial?: (text: string) => void, context?: TranslationContext): Promise<string> {
    const generation = this.cache.syncGeneration();
    const values: string[] = [];
    for (const source of this.worker.preprocess(text, this.settings.provider === 'ai')) {
      signal.throwIfAborted();
      if (!translationBlockNeedsTranslation(source.replace(/⟦\d+⟧/g, ''), true)) { values.push(source); continue; }
      const ai = this.settings.provider === 'ai' ? this.settings.ai : undefined;
      const serviceKey = ai ? `ai:${this.settings.profileId}:${this.settings.profileRevision}:${normalizeAiBaseUrl(ai.baseUrl)}:${ai.model}` : `${this.settings.profileId}:${this.settings.profileRevision}:${this.settings.provider}`;
      const identity = JSON.stringify([serviceKey, ai ? TRANSLATION_PROMPT_VERSION : '', ai?.prompt ?? '', ai ? context ?? null : null, 'zh-CN', source]);
      const resumePrefetch = ai && priority !== 'prefetch' ? this.tasks.holdPrefetch(signal) : undefined;
      let key: string;
      try { key = await translationTextFingerprint([identity], crypto.subtle); }
      finally { resumePrefetch?.(); }
      signal.throwIfAborted();
      const cached = this.cache.get(key);
      if (cached !== undefined) {
        const formatted = this.worker.format(source, cached);
        onPartial?.(values.join('') + formatted);
        values.push(formatted); continue;
      }
      let keys = this.pendingKeys.get(owner);
      if (!keys) { keys = new Set(); this.pendingKeys.set(owner, keys); }
      keys.add(key);
      if (this.foregroundOwner === owner) this.setForeground(owner);
      const listener = (partial: string): void => { if (!signal.aborted) onPartial?.(values.join('') + partial); };
      let listeners = this.partialListeners.get(key);
      if (!listeners) { listeners = new Set(); this.partialListeners.set(key, listeners); }
      listeners.add(listener);
      try {
        if (ai) {
          let inflight = this.aiInflight.get(key);
          if (!inflight) {
            const controller = new AbortController();
            const promise = this.worker.batcher.request(key, { text: source, group: owner, ...(context ? { context } : {}),  }, this.priorities.get(owner) ?? priority, controller.signal,
              partial => {
                const active = this.aiInflight.get(key);
                if (active?.controller === controller) active.partial = partial;
                for (const callback of this.partialListeners.get(key) ?? []) callback(partial);
              })
              .then(value => { controller.signal.throwIfAborted(); const translated = this.worker.format(source, value); this.cache.set(key, translated, generation); return translated; })
              .finally(() => { if (this.aiInflight.get(key)?.controller === controller) this.aiInflight.delete(key); });
            inflight = { controller, promise }; this.aiInflight.set(key, inflight);
          } else {
            if (priority === 'visible' || priority === 'interactive') this.worker.batcher.promote(key, priority);
            // A remounted view should not wait for the next token.
            if (inflight.partial !== undefined) listener(inflight.partial);
          }
          const translated = await new Promise<string>((resolve, reject) => {
            const abort = (): void => reject(new DOMException('已取消', 'AbortError'));
            signal.addEventListener('abort', abort, { once: true });
            inflight.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
            if (signal.aborted) abort();
          });
          signal.throwIfAborted(); values.push(translated); continue;
        }
        values.push(await withTranslationRetry(async () => {
          // Another subscriber may have completed while this retry was backing off.
          const reused = this.cache.get(key);
          if (reused !== undefined) return this.worker.format(source, reused);
          return this.tasks.request({ key, serviceKey,
          priority: this.priorities.get(owner) ?? priority, signal,
          quota: { requestsPerMinute: 60, tokensPerMinute: 0 },
          estimatedTokens: Math.ceil((source.length + (context?.before.length ?? 0) + (context?.after.length ?? 0) + 400) * 1.5),
        }, async requestSignal => {
          const reused = this.cache.get(key);
          if (reused !== undefined) return this.worker.format(source, reused);
          const metric = measureRequest(this.settings.provider); let success = false;
          try {
            const translated = await translate(source, this.settings, requestSignal, partial => { metric.content(); for (const callback of this.partialListeners.get(key) ?? []) callback(partial); }, context);
            requestSignal.throwIfAborted(); this.cache.set(key, translated, generation); success = true; return translated;
          } finally { metric.finish(success); }
        }); }, signal));
      } finally { keys.delete(key); listeners.delete(listener); if (!listeners.size && this.partialListeners.get(key) === listeners) this.partialListeners.delete(key); }
    }
    return this.worker.format(text, values.join(''));
  }
  destroy(): void { for (const entry of this.aiInflight.values()) entry.controller.abort(); this.aiInflight.clear(); this.worker.destroy(); this.partialListeners.clear(); this.priorities.clear(); this.pendingKeys.clear(); this.foregroundOwner = undefined; this.cache.flush(); }
  resetPending(): void { this.destroy(); this.worker = new TranslationWorkerController(this.settings.ai, this.quota); }
}
