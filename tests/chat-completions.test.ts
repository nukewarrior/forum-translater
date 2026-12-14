// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { aiEndpoint, aiRequestBody, ChatCompletionStreamDecoder, decodeChatCompletion, translateAi } from '../src/translation/ai';
import { DEFAULTS, type AiProfile } from '../src/settings';

const ai: AiProfile = { ...DEFAULTS.ai, protocol: 'chat-completions',
  baseUrl: 'https://api.example.com/v1', model: 'test-model', apiKey: '', reasoningEffort: 'auto' };
const chunk = (payload: unknown): string => 'data: ' + JSON.stringify(payload) + '\n\n';
const completed = (text: string): string => JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('uses Chat Completions fields without a Responses-specific payload', () => {
  expect(aiEndpoint(ai)).toBe('https://api.example.com/v1/chat/completions');
  const body = aiRequestBody(ai, [{ text: 'Hello' }]) as Record<string, unknown>;
  expect(body).toMatchObject({ model: 'test-model', stream: true });
  expect(body.messages).toEqual([{ role: 'system', content: expect.any(String) }, { role: 'user', content: expect.stringContaining('Hello') }]);
  expect(body).not.toHaveProperty('input');
  expect(body).not.toHaveProperty('reasoning');
  expect(body).not.toHaveProperty('reasoning_effort');
  expect(body).not.toHaveProperty('store');
});
it('decodes fragmented SSE without rendering reasoning tokens', () => {
  const decoder = new ChatCompletionStreamDecoder();
  const text = chunk({ choices: [{ delta: { reasoning_content: 'private thinking' } }] })
    + chunk({ choices: [{ delta: { content: '{"section_0":"你' } }] })
    + chunk({ choices: [{ delta: { content: '好"}' } }] }) + 'data: [DONE]\n\n';
  expect(decoder.push(text.slice(0, 13))).toBe('');
  expect(decoder.push(text, true)).toBe('{"section_0":"你好"}');
  expect(decoder.done).toBe(true);
  const bad = new ChatCompletionStreamDecoder();
  expect(() => bad.push(chunk({ choices: [{ delta: {}, finish_reason: 'length' }] }), true)).toThrow('长度限制');
});
it('accepts a naturally closed Chat stream with finish_reason stop and no [DONE]', async () => {
  const abort = vi.fn();
  const sse = chunk({ choices: [{ delta: { content: '{"section_0":"你好"}' } }] })
    + chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] })
    + chunk({ usage: { total_tokens: 15 }, choices: [] });
  vi.stubGlobal('GM_xmlhttpRequest', (options: GmRequestOptions) => {
    queueMicrotask(() => {
      options.onprogress?.({ status: 200, responseText: sse });
      options.onload?.({ status: 200, responseText: sse });
    });
    return { abort };
  });
  await expect(translateAi('Hello', ai, new AbortController().signal)).resolves.toBe('你好');
  expect(abort).not.toHaveBeenCalled();
});

it('still rejects a naturally ended Chat stream with no stop signal and incomplete JSON', async () => {
  const body = chunk({ choices: [{ delta: { content: '{"section_0":"你' } }] });
  vi.stubGlobal('GM_xmlhttpRequest', (options: GmRequestOptions) => {
    queueMicrotask(() => options.onload?.({ status: 200, responseText: body }));
    return { abort: vi.fn() };
  });
  await expect(translateAi('Hello', ai, new AbortController().signal))
    .rejects.toThrow('未完整结束');
});

it('rejects truncated non-stream content and accepts a complete choice', () => {
  expect(decodeChatCompletion(completed('{"section_0":"你好"}'))).toBe('{"section_0":"你好"}');
  expect(() => decodeChatCompletion(JSON.stringify({ choices: [{ message: { content: 'x' }, finish_reason: 'length' }] }))).toThrow('长度限制');
});
it('sends no Authorization header for an empty API Key', async () => {
  const transport = vi.fn((options: GmRequestOptions) => {
    queueMicrotask(() => options.onload?.({ status: 200, responseText: completed('{"section_0":"你好"}') }));
    return { abort: vi.fn() };
  });
  vi.stubGlobal('GM_xmlhttpRequest', transport);
  await expect(translateAi('Hello', ai, new AbortController().signal)).resolves.toBe('你好');
  expect(transport).toHaveBeenCalledOnce();
  expect(transport.mock.calls[0]?.[0].headers).not.toHaveProperty('Authorization');
  expect(transport.mock.calls[0]?.[0].url).toContain('/chat/completions');
});
it('retries once without streaming only after an explicit unsupported-stream error', async () => {
  const transport = vi.fn((options: GmRequestOptions) => {
    queueMicrotask(() => options.onload?.(transport.mock.calls.length === 1
      ? { status: 400, responseText: '{"error":{"message":"stream is not supported"}}' }
      : { status: 200, responseText: completed('{"section_0":"你好"}') }));
    return { abort: vi.fn() };
  });
  vi.stubGlobal('GM_xmlhttpRequest', transport);
  await expect(translateAi('Hello', { ...ai, magpieSession: true }, new AbortController().signal)).resolves.toBe('你好');
  expect(transport).toHaveBeenCalledTimes(2);
  const session = transport.mock.calls[0]?.[0].headers?.['X-Magpie-Session'];
  expect(session).toBeTruthy();
  expect(transport.mock.calls[1]?.[0].headers?.['X-Magpie-Session']).toBe(session);
  expect(JSON.parse(String(transport.mock.calls[0]?.[0].data)).stream).toBe(true);
  expect(JSON.parse(String(transport.mock.calls[1]?.[0].data)).stream).toBe(false);
});

it('keeps a Chat Completions connection open through [DONE], trailing usage and HTTP EOF', async () => {
  let options: GmRequestOptions | undefined;
  const abort = vi.fn();
  vi.stubGlobal('GM_xmlhttpRequest', (value: GmRequestOptions) => { options = value; return { abort }; });
  const progress = vi.fn();
  const promise = translateAi('Hello', ai, new AbortController().signal, progress);
  const resolved = vi.fn();
  void promise.then(resolved);

  let responseText = chunk({ choices: [{ delta: { content: '{"section_0":"你好"}' } }] });
  options?.onprogress?.({ status: 200, responseText });
  expect(progress).toHaveBeenCalledWith('你好');
  await Promise.resolve();
  expect(resolved).not.toHaveBeenCalled();
  expect(abort).not.toHaveBeenCalled();

  responseText += 'data: [DONE]\n\n';
  options?.onprogress?.({ status: 200, responseText });
  await Promise.resolve();
  expect(resolved).not.toHaveBeenCalled();
  expect(abort).not.toHaveBeenCalled();

  responseText += chunk({ usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 }, choices: [] });
  options?.onload?.({ status: 200, responseText });
  expect(await promise).toBe('你好');
  expect(abort).not.toHaveBeenCalled();
});

it('reports a provider terminal failure after full JSON instead of claiming success', async () => {
  let options: GmRequestOptions | undefined;
  const abort = vi.fn();
  vi.stubGlobal('GM_xmlhttpRequest', (value: GmRequestOptions) => { options = value; return { abort }; });
  const promise = translateAi('Hello', ai, new AbortController().signal);
  options?.onprogress?.({ status: 200, responseText: chunk({ choices: [{ delta: { content: '{"section_0":"你好"}' } }] }) });
  options?.onprogress?.({ status: 200, responseText: chunk({ choices: [{ delta: { content: '{"section_0":"你好"}' } }] }) + chunk({ choices: [{ delta: {}, finish_reason: 'length' }] }) });
  await expect(promise).rejects.toThrow('长度限制');
  expect(abort).toHaveBeenCalledOnce();
});
