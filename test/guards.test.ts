// What keeps real services, hidden paths and secrets out of reach.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { badReport, type Report } from '../src/agents/examine.ts';
import { shown } from '../src/agents/session.ts';
import { commitOf, Copy, makeCopy } from '../src/copy.ts';
import { runDatabase } from '../src/data.ts';
import { docFacts } from '../src/facts/docs.ts';
import { isHome, modelConfig } from '../src/model.ts';
import { cannotClose } from '../src/net.ts';
import { followups } from '../src/plan.ts';
import { checkModel } from '../src/preflight.ts';
import { run } from '../src/process.ts';
import { Files } from '../src/safety.ts';
import { parseTarget } from '../src/target.ts';

const top = mkdtempSync(join(tmpdir(), 'tutkija-')); after(() => rmSync(top, { recursive: true, force: true }));
const dir = (name: string) => { const d = join(top, name); mkdirSync(join(d, 'maintenance'), { recursive: true }); return d; };
const target = (more: object) => parseTarget(JSON.stringify({ name: 'a', about: 'b', ...more }));
const cannot = await cannotClose(), PORT = 8157;

/** Tries one address and says how it went. */
const TRY = `const t=(port)=>new Promise(d=>{const s=require('node:net').connect(port,'127.0.0.1');s.on('connect',()=>{s.destroy();d('reached')});s.on('error',()=>d('stopped'))});`;
const listener = () => new Promise<{ port: number; close(): void }>((done) => { const s = createServer((c) => c.destroy()).listen(0, '127.0.0.1', () => done({ port: (s.address() as { port: number }).port, close: () => s.close() })); });

test('the copy answers but reaches nothing, in setup and when it runs; with "open" it does', { skip: cannot && `the network cannot be closed here: ${cannot}` }, async () => {
  assert.equal(target({ copy: { start: ['a'] } }).copy!.network, 'closed');
  const away = await listener();
  try {
    for (const [network, expected] of [['closed', 'stopped'], ['open', 'reached']] as const) {
      const d = dir(`net-${network}`), copy = join(d, 'copy'); mkdirSync(copy);
      writeFileSync(join(copy, 'setup.js'), `${TRY}t(${away.port}).then(r=>require('node:fs').writeFileSync('setup.txt',r))`);
      writeFileSync(join(copy, 'server.js'), `${TRY}require('node:http').createServer(async(q,r)=>r.end(q.url==='/try'?await t(${away.port}):'ok')).listen(process.env.PORT)`);
      const c = new Copy({ dir: d, copy, port: PORT, target: target({ copy: { start: [process.execPath, 'server.js'], setup: [[process.execPath, 'setup.js']], network } }).copy!, database: undefined, started: () => {} });
      try {
        await c.setup(); assert.equal(readFileSync(join(copy, 'setup.txt'), 'utf8'), expected, network);
        await c.start(); assert.equal((await c.ask('GET', '/try')).body, expected, network);
        // The port is free again after a stop, and a second start works.
        await c.stop(); await c.start(); assert.equal((await c.ask('GET', '/')).body, 'ok');
      } finally { await c.end(); }
    }
  } finally { away.close(); }
});
const image = await run(['docker', 'image', 'inspect', 'postgres:16'], { cwd: top }).then((r) => r.code === 0, () => false);
test('the closed copy still reaches its own Postgres', { skip: cannot ? 'the network cannot be closed here' : !image && 'no postgres:16 image here' }, async () => {
  const d = dir('net-pg'), copy = join(d, 'copy'); mkdirSync(copy);
  writeFileSync(join(copy, 'server.js'), `${TRY}require('node:http').createServer(async(q,r)=>{const a=await t(Number(new URL(process.env.DATABASE_URL).port));r.statusCode=a==='reached'?200:500;r.end(a)}).listen(process.env.PORT)`);
  const t = target({ copy: { start: [process.execPath, 'server.js'], database: { type: 'postgres', env: 'DATABASE_URL', container: 'postgres:16' } } }).copy!;
  const database = runDatabase(t.database!, { run: 'guards-pg', dir: d, copy, project: d }), c = new Copy({ dir: d, copy, port: PORT, target: t, database, started: () => {} });
  try { await database.create(); await c.start(); assert.equal((await c.ask('GET', '/')).body, 'reached'); } finally { await c.end(); await database.drop(); }
});

test('a hidden path is never the project itself or outside it', () => {
  for (const bad of ['', '.', './', 'x/..', '..', '../x', '/etc']) assert.throws(() => target({ hide: [bad] }), /tutkija\.json/, JSON.stringify(bad));
  target({ hide: ['data'] });
});
test('a login form without fields is refused', () => {
  const login = (steps: object[]) => ({ copy: { start: ['a'], login: { path: '/l', check: '/', steps } } });
  assert.throws(() => target(login([{}])), /at least one field/); target(login([{ a: 'b' }]));
});
test('a wrong address or context window of the model is a check that says how to fix it', async () => {
  const env = { TUTKIJA_LLM: 'http://localhost:1/v1', TUTKIJA_MODEL: 'm' };
  assert.equal(isHome('not an address'), false);
  assert.match((await checkModel(modelConfig({ ...env, TUTKIJA_LLM: 'nonsense' }))).note, /not an address/);
  assert.match((await checkModel(modelConfig({ ...env, TUTKIJA_CONTEXT: 'lots' }))).note, /TUTKIJA_CONTEXT/);
  assert.equal(modelConfig({ ...env, TUTKIJA_CONTEXT: '' }).window, 131_072);
});
test('an .env in git is removed from the copy in every folder, without following links', async () => {
  const project = dir('envs'), outside = dir('outside'), copy = join(top, 'envs-copy');
  mkdirSync(join(project, 'sub')); writeFileSync(join(project, 'sub/.env'), 'A=1'); writeFileSync(join(project, 'sub/a.js'), '1'); writeFileSync(join(outside, '.env'), 'B=2'); symlinkSync(outside, join(project, 'out'));
  const git = async (...a: string[]) => { const r = await run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: project }); assert.equal(r.code, 0, r.out); };
  await git('init', '-q'); await git('add', '-A', '-f'); await git('commit', '-qm', 'x');
  const { commit, prefix } = await commitOf(project);
  await makeCopy(project, target({}), commit, prefix, copy);
  assert.ok(!existsSync(join(copy, 'sub/.env'))); assert.ok(existsSync(join(copy, 'sub/a.js'))); assert.ok(existsSync(join(outside, '.env')));
});
test('a name in a document is not looked for outside the project', () => {
  const root = dir('docs'); writeFileSync(join(top, 'beyond.json'), '{}'); writeFileSync(join(root, 'README.md'), 'See `x/../../beyond.json`.\n');
  assert.match(docFacts(new Files(root, []), []), /beyond\.json` no such file/);
});
test('a tool that refuses says no token, and such a line can still be quoted', async () => {
  const token = `ghp_${'a'.repeat(36)}`;
  await assert.rejects(shown(() => { throw new Error(`bad ${token}`); }), /bad \[redacted\]/);
  const root = dir('quote'); writeFileSync(join(root, 'a.ts'), `const t = '${token}';\n`);
  assert.deepEqual(badReport(new Files(root, []), { sources: ['a.ts:1'], quote: "const t = '[redacted]';" } as Report), []);
});
test('a follow-up keeps what it was given, so that nothing is lost when it does not finish', () => {
  const s = { what: 'the limit is wrong in some case', why: 'not seen', sources: ['src/a.ts:1'] };
  assert.deepEqual(followups([s], []).flatMap((p) => p.suspicions), [s]);
});
