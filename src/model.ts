// The model: any OpenAI-compatible endpoint, named with TUTKIJA_LLM, TUTKIJA_MODEL and TUTKIJA_API_KEY.
// There is no default: the code of a project never goes to a model that nobody chose.
import { isIPv4 } from 'node:net';
import { createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';

export interface ModelConfig { url: string; id: string; key: string | undefined; hosted: boolean; window: number }

/** An address on this machine or in a private network. */
export function isHome(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const h = new URL(url).hostname.replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || (isIPv4(h) && /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h)) || /\.(local|lan|home\.arpa)$/.test(h);
}

export function modelConfig(env: NodeJS.ProcessEnv = process.env): ModelConfig {
  const url = (env.TUTKIJA_LLM ?? '').replace(/\/+$/, '');
  return { url, id: env.TUTKIJA_MODEL ?? '', key: env.TUTKIJA_API_KEY || undefined, hosted: !url || !isHome(url), window: Number(env.TUTKIJA_CONTEXT || 131_072) };
}

/** A Qwen on a server of one's own: its template has a switch for thinking. Other models use their own default. */
const ownQwen = (c: ModelConfig) => !c.hosted && /qwen/i.test(c.id);

export function provider(c: ModelConfig) {
  return createProvider({
    id: 'tutkija',
    auth: { apiKey: { name: 'TUTKIJA_API_KEY', resolve: async () => ({ auth: { apiKey: c.key ?? 'unused' } }) } },
    models: [{
      id: c.id, name: c.id, api: 'openai-completions', provider: 'tutkija', baseUrl: c.url,
      ...(ownQwen(c) ? { reasoning: true, compat: { thinkingFormat: 'qwen-chat-template' as const } } : { reasoning: false }),
      input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: c.window, maxTokens: 12_000,
    }],
    api: openAICompletionsApi(),
  });
}
/** A session that has read this much gives its result: a small model follows its task worse in a long conversation, and a
 * full one cannot answer at all. */
export const contextLimit = (c: ModelConfig) => Math.min(80_000, Math.round(c.window * 0.6));
export const specifier = (c: ModelConfig) => `tutkija/${c.id}`;

/** One tiny request. Throws with the reason when the model does not answer. */
export async function ping(c: ModelConfig): Promise<string> {
  const h = { 'content-type': 'application/json', ...(c.key ? { authorization: `Bearer ${c.key}` } : {}) };
  const started = performance.now();
  const r = await fetch(`${c.url}/chat/completions`, {
    method: 'POST', headers: h, signal: AbortSignal.timeout(180_000),
    body: JSON.stringify({ model: c.id, messages: [{ role: 'user', content: 'Answer with the word ready.' }], max_tokens: 16, ...(ownQwen(c) ? { chat_template_kwargs: { enable_thinking: false } } : {}) }),
  });
  const body = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${body.slice(0, 200)}`);
  if (!JSON.parse(body).choices?.length) throw new Error(`no answer in the reply: ${body.slice(0, 200)}`);
  return `${c.id} answers in ${Math.round(performance.now() - started)} ms`;
}
