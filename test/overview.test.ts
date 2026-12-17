// The whole session loop with a made-up model: what the runtime does with the tools, the budget and the result.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { init } from '@flue/runtime';
import { start } from '@flue/runtime/node';
import { type Overview, overviewAgent, type OverviewResult } from '../src/agents/overview.ts';
import { provider } from '../src/model.ts';
import { Files } from '../src/safety.ts';
import { parseTarget } from '../src/target.ts';
import { readerTools } from '../src/tools/reader.ts';

const root = mkdtempSync(join(tmpdir(), 'tutkija-')); after(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, 'a.ts'), 'one\ntwo\nthree'); writeFileSync(join(root, 'README.md'), '# a');
const result = (source: string): Overview => ({ purpose: 'p', users: 'u', parts: [1, 2].map((n) => ({ name: `n${n}`, does: 'd', files: ['a.ts'], sources: [source] })), actions: [{ where: '/', action: 'see', changes: 'nothing', sources: ['README.md:1'] }], loop: ['open'], stops: [], questions: [] });

/** Plays a script: each entry is the tool call of one answer, or a text. */
async function play(script: (string | [string, unknown])[], budget = 10, context = 0) {
  const seen: { tools: string[]; last: string; all: string; key: string | undefined }[] = [];
  const server = createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }).on('end', () => {
    const body = JSON.parse(b), step = script[seen.length] ?? 'nothing more'; seen.push({ tools: (body.tools ?? []).map((t: any) => t.function.name), last: JSON.stringify(body.messages.at(-1)), all: b, key: q.headers.authorization });
    r.setHeader('content-type', 'text/event-stream');
    const delta = typeof step === 'string' ? { content: step } : { tool_calls: [{ index: 0, id: `c${seen.length}`, type: 'function', function: { name: step[0], arguments: JSON.stringify(step[1]) } }] };
    for (const c of [{ delta: { role: 'assistant', ...delta }, finish_reason: null }, { delta: {}, finish_reason: typeof step === 'string' ? 'stop' : 'tool_calls' }]) r.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, ...c }] })}\n\n`);
    r.end('data: [DONE]\n\n');
  }); });
  const port = await new Promise<number>((done) => server.listen(0, () => done((server.address() as { port: number }).port)));
  const model = { url: `http://localhost:${port}/v1`, id: 'm', key: 'the-key', hosted: true, window: 100_000 }, files = new Files(root, []), target = parseTarget('{"name":"a","about":"b"}');
  const agent = overviewAgent({ target, files, tools: readerTools({ files, project: root, target, copy: undefined, database: undefined }), model, running: false, context: () => context }, budget);
  const flue = await start({ agents: [agent], env: {}, providers: [provider(model)] });
  try { const h = init(agent), reply = await h.read(await h.dispatch('Begin.')); return { seen, result: reply.data.result?.at(-1) as OverviewResult | undefined }; } finally { await flue.stop(); server.close(); }
}

test('a right result ends the session at once', async () => {
  const { seen, result: r } = await play([['read_file', { path: 'a.ts' }], ['submit_result', result('a.ts:1 (one), a.ts:2-3')]]);
  assert.equal(seen.length, 2); assert.deepEqual(r!.overview.parts[0]!.sources, ['a.ts:1', 'a.ts:2-3']); assert.deepEqual(r!.unchecked, []);
  assert.equal(seen[0]!.key, 'Bearer the-key');
  assert.ok(!seen[0]!.tools.some((t) => /request|sql|measure|bash|write|edit/.test(t)), seen[0]!.tools.join());
});
test('a source that does not exist is sent back, and marked when it stays', async () => {
  const bad = await play([['submit_result', result('a.ts:99')], ['submit_result', result('gone.ts:1')], ['submit_result', result('a.ts:99')]]);
  assert.match(bad.seen[1]!.last, /only 3 lines, not 99/); assert.match(bad.seen[2]!.last, /no file gone.ts/);
  assert.equal(bad.seen.length, 3); assert.deepEqual(bad.result!.unchecked, ['a.ts has only 3 lines, not 99']);
});
test('a session that only talks is sent back to work; without a result it ends', async () => {
  assert.ok((await play(['I am done.', ['submit_result', result('a.ts:1')]])).result);
  const { seen, result: r } = await play([]); assert.equal(r, undefined); assert.equal(seen.length, 5);
});
test('when the budget is used only the result is left', async () => {
  const { seen } = await play([['read_file', { path: 'a.ts' }], ['list_files', {}], ['submit_result', result('a.ts:1')]], 2);
  assert.match(seen[2]!.all, /budget is used/); assert.ok(!seen[2]!.tools.includes('read_file')); assert.ok(seen[2]!.tools.includes('submit_result'));
});
test('when the conversation is too long only the result is left', async () => {
  const { seen } = await play([['read_file', { path: 'a.ts' }], ['submit_result', result('a.ts:1')]], 10, 70_000);
  assert.match(seen[1]!.all, /the tools are closed/); assert.ok(!seen[1]!.tools.includes('read_file')); assert.ok(seen[1]!.tools.includes('submit_result'));
});
