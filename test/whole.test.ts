// A whole run with a made-up model: from the overview to the findings in the project, and a second run after a fix.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Knowledge } from '../src/knowledge/store.ts';
import { run } from '../src/process.ts';

const top = mkdtempSync(join(tmpdir(), 'tutkija-')), project = join(top, 'wholeapp'), cli = join(import.meta.dirname, '..', 'src', 'run.ts'), runs = join(import.meta.dirname, '..', 'tulokset');
mkdirSync(join(project, 'src'), { recursive: true }); mkdirSync(join(project, 'maintenance'));
const put = (f: string, t: string) => writeFileSync(join(project, f), t), read = (f: string) => readFileSync(join(project, 'maintenance', f), 'utf8');
put('README.md', '# app\n\nShows ten orders.\n'); put('src/a.js', 'const limit = 9;\nexport const orders = (l) => l.slice(0, limit);\n'); put('maintenance/tutkija.json', JSON.stringify({ name: 'wholeapp', about: 'Orders.' }));
const git = async (...a: string[]) => { const r = await run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: project }); assert.equal(r.code, 0, r.out); };
await git('init', '-q'); await git('add', '-A'); await git('commit', '-qm', 'x');

const at = ['src/a.js:1'], asked: { kind: string; body: string }[] = [];
let verdict = 'confirmed';
const answer = (kind: string, n: number, body: string): [string, unknown] | [string, unknown][] => {
  if (kind === 'understand' && n === 1) return ['hint', { kind: 'fault', what: 'visitor addresses are written to the log', why: 'no reason is given', sources: at }];
  if (body.includes('Your task: these suspicions')) return ['submit_result', { summary: 's', rules: [], suspicions: [{ what: 'dates may be wrong in winter', why: 'ask the owner', sources: at }], notExamined: [] }];
  if (kind === 'overview') return ['submit_result', { purpose: 'p', users: 'u', parts: ['List', 'Read me'].map((name) => ({ name, does: 'd', files: ['src/a.js'], sources: at })), actions: [{ where: '/', action: 'see', changes: 'nothing', sources: at }], loop: ['open'], stops: [], questions: [] }];
  if (n === 0 && kind !== 'examine') return ['read_file', { path: 'src/a.js' }];
  if (kind === 'understand') return ['submit_result', { job: 'Shows the orders.', works: [{ step: 'takes a list', sources: at }, { step: 'cuts it', sources: ['src/a.js:2'] }], data: [], rules: ['ten orders are shown', 'the order stays', 'an empty list is allowed'].map((rule) => ({ rule, from: 'document', sources: ['README.md:3'] })), careful: [{ what: 'the limit is also in the read me', sources: at }], questions: [] }];
  if (kind === 'check') return ['submit_result', { verdict, evidence: 'proven', severity: 'medium', proof: 'the code says 9', sources: at, proposalProblem: 'the test needs a change too' }];
  if (n === 0) return ['Only nine orders are shown', 'The export function hides everything else'].map((title) => ['report', { title, kind: 'bug', severity: 'high', sources: at, quote: 'const limit = 9;', steps: 's', expected: 'ten', actual: 'nine', proposal: 'use 10', breaks: 'S1' }] as [string, unknown]);
  // The first result forgets the rules it was given, and is sent back.
  return ['submit_result', { summary: 's', rules: n === 2 ? [] : [{ id: 'S1', rule: 'ten', holds: 'no', sources: at }, { id: 'S2', rule: 'order', holds: 'yes', sources: at }, { id: 'S3', rule: 'empty', holds: 'not sure', sources: at }], suspicions: [{ what: 'dates may be wrong in winter', why: 'no data', sources: at }], notExamined: [] }];
};
const server = createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }).on('end', () => {
  if (!b || !JSON.parse(b).stream) { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({ data: [], choices: [{ message: { content: 'ready' } }] })); }
  const body = JSON.parse(b), kind = b.includes('You find out what this application is for') ? 'overview' : b.includes('You explain one part') ? 'understand' : b.includes('You examine one thing') ? 'examine' : 'check';
  asked.push({ kind, body: b });
  const out = answer(kind, body.messages.filter((m: { role: string }) => m.role === 'tool').length, b), calls = (Array.isArray(out[0]) ? out : [out]) as [string, unknown][];
  r.setHeader('content-type', 'text/event-stream');
  for (const c of [{ delta: { role: 'assistant', tool_calls: calls.map(([name, data], index) => ({ index, id: `c${asked.length}-${index}`, type: 'function', function: { name, arguments: JSON.stringify(data) } })) }, finish_reason: null }, { delta: {}, finish_reason: 'tool_calls' }]) r.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, ...c }] })}\n\n`);
  r.end('data: [DONE]\n\n');
}); });
const port = await new Promise<number>((done) => server.listen(0, () => done((server.address() as { port: number }).port)));
after(() => { server.close(); rmSync(top, { recursive: true, force: true }); for (const d of readdirSync(runs)) if (d.startsWith('wholeapp-')) rmSync(join(runs, d), { recursive: true, force: true }); });
const tutkija = async (...args: string[]) => { asked.length = 0; const r = await run([process.execPath, cli, project, ...args], { cwd: top, env: { PATH: process.env.PATH!, HOME: process.env.HOME!, TUTKIJA_LLM: `http://localhost:${port}/v1`, TUTKIJA_MODEL: 'm', TUTKIJA_PORT: '8158' } }); assert.equal(r.code, 0, r.out); return r.out; };
const book = () => JSON.parse(read('knowledge.json')) as Knowledge, kinds = () => [...new Set(asked.map((a) => a.kind))];

test('--only understand draws the map and looks for no faults', async () => {
  await tutkija('--readers', '--only', 'understand'); assert.deepEqual(kinds(), ['overview', 'understand']);
  assert.match(read('map.md'), /\| S1 \| ten orders are shown \| document \| not tested \|/);
});
test('a run tests the rules of the map and brings a checked finding', async () => {
  const out = await tutkija('--readers', '--only', 'part'); assert.deepEqual(kinds(), ['examine', 'check'], out);
  assert.match(asked.find((a) => a.kind === 'examine')!.body, /S2 \(document\): the order stays/);
  assert.match(asked.find((a) => a.kind === 'examine')!.body, /careful: the limit is also in the read me/);
  assert.ok(asked.some((a) => a.body.includes('S1, S2, S3 are missing'))); assert.match(asked.find((a) => a.kind === 'check')!.body, /S1: ten orders are shown/);
  assert.deepEqual(book().findings.map((f) => [f.id, f.status, f.breaks]), [['M1', 'open', 'S1'], ['M2', 'open', 'S1']]);
  // The model's conversations are large and only an interrupted run needs them.
  const last = readdirSync(runs).filter((d) => d.startsWith('wholeapp-')).sort().at(-1)!; assert.deepEqual(readdirSync(join(runs, last)).filter((x) => x.startsWith('flue.db')), []); assert.ok(readdirSync(join(runs, last)).includes('loki.txt'));
  assert.ok(book().findings.every((f) => f.check)); assert.match(out, /following up 1/);
  assert.deepEqual(book().questions.map((q) => q.question), ['visitor addresses are written to the log', 'dates may be wrong in winter']);
  assert.match(read('map.md'), /\| S1 \| ten orders are shown \| document \| no \(M1, M2\) \|/); assert.match(read('findings.md'), /The proposal has a problem:\*\* the test needs/);
});
test('when nothing has changed no model time is spent', async () => { await tutkija('--readers', '--only', 'part'); assert.deepEqual(kinds(), []); });
test('after a fix the finding is checked again', async () => {
  await tutkija('--set', 'M1', 'fixed', 'abc'); put('src/a.js', 'const limit = 10;\nexport const orders = (l) => l.slice(0, limit);\n'); await git('commit', '-qam', 'y');
  verdict = 'refuted'; await tutkija('--readers', '--only', 'part');
  assert.equal(book().findings[0]!.status, 'fixed'); assert.match(book().findings[0]!.history.at(-1)!.what, /the problem is gone/);
  assert.deepEqual(book().parts.flatMap((p) => p.rules).map((r) => r.id), ['S1', 'S2', 'S3']);
});
test('with a running copy the pages are gone through in the same run, and their findings need no checker', async () => {
  put('src/server.cjs', "require('node:http').createServer((q,r)=>{r.setHeader('content-type','text/html');r.end('<!doctype html><html lang=en><title>t</title><main><h1>Orders</h1><img src=data:, class=order-picture></main>')}).listen(process.env.PORT)\n"); await git('add', '-A'); await git('commit', '-qm', 'z');
  put('maintenance/tutkija.json', JSON.stringify({ name: 'wholeapp', about: 'Orders.', copy: { start: ['node', 'src/server.cjs'], network: 'open' } }));
  const out = await tutkija('--only', 'pages,part'), f = book().findings.find((x) => x.machine === 'axe:image-alt')!;
  assert.ok(f, out); assert.equal(f.status, 'open'); assert.ok(!asked.some((a) => a.kind === 'check' && a.body.includes('axe: image-alt'))); assert.ok(kinds().includes('overview'));
});
