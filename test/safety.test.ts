import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { chromium } from 'playwright';
import { childEnv, Files, hiddenByDefault, redact, stayHome } from '../src/safety.ts';

const top = mkdtempSync(join(tmpdir(), 'tutkija-')), root = join(top, 'app');
after(() => rmSync(top, { recursive: true, force: true }));
mkdirSync(join(root, 'src'), { recursive: true }); mkdirSync(join(root, 'real')); mkdirSync(join(top, 'app-other'));
for (const [f, t] of [['src/a.ts', 'a'], ['.env', 'K=1'], ['src/x.db', 'x'], ['real/people.txt', 'p'], ['key.pem', 'k']] as const) writeFileSync(join(root, f), t);
writeFileSync(join(top, 'outside.txt'), 'o'); writeFileSync(join(top, 'app-other', 'f.txt'), 'o');
symlinkSync(join(top, 'outside.txt'), join(root, 'src', 'link.txt')); symlinkSync(join(root, '.env'), join(root, 'src', 'env.txt')); symlinkSync(join(root, 'real'), join(root, 'src', 'folder'));
const files = new Files(root, ['real/']);

test('only visible files can be read', () => {
  assert.equal(files.resolve('src/a.ts'), join(files.root, 'src/a.ts'));
  for (const p of ['../outside.txt', '../app-other/f.txt', '/etc/passwd', '.env', 'src/../.env', 'src/x.db', 'real', 'real/people.txt', 'key.pem', 'src/link.txt', 'src/env.txt', 'src/folder/people.txt', 'missing'])
    assert.throws(() => files.resolve(p), /no such file/, p);
  assert.deepEqual(files.list(), ['src/a.ts']);
});
test('names that are hidden everywhere', () => {
  for (const f of ['.env.local', 'a/.git/config', 'node_modules/x/i.js', 'id_ed25519', 'data/app.db-wal', 'app.db.backup-1', 'x.sqlite3', 'cert.key']) assert.ok(hiddenByDefault(f), f);
  for (const f of ['src/db.ts', 'src/environment.ts', 'docs/keys.md', 'src/idea.ts']) assert.ok(!hiddenByDefault(f), f);
});
test('secrets of the host do not reach a child', () => {
  process.env.VERY_SECRET = 'x';
  const e = childEnv('/h', { PORT: '1' });
  assert.equal(e.VERY_SECRET, undefined); assert.equal(e.HOME, '/h'); assert.equal(e.PORT, '1'); assert.ok(e.PATH);
});
test('token-like strings are removed, code is not', () => {
  process.env.TUTKIJA_API_KEY = 'my-own-hosted-key';
  for (const s of [`ghp_${'a1'.repeat(18)}`, `sk-proj-${'a1'.repeat(15)}`, 'my-own-hosted-key', `apiKey = "${'a1'.repeat(12)}"`, 'postgres://u:hunter2@h/db']) { const r = redact(`x ${s} y`); assert.match(r, /\[redacted\]/, s); assert.ok(!r.includes('hunter2')); }
  delete process.env.TUTKIJA_API_KEY;
  for (const s of ['f6770d4aefa80fd2af6f862e767ae9812270aa11', 'const token = req.body.token', 'password: string', 'http://localhost:8151/a@b']) assert.equal(redact(s), s);
});
test('the browser reaches only the copy', async () => {
  const hits: string[] = [], serve = (name: string) => new Promise<{ port: number; close(): void }>((done) => { const s = createServer((q, r) => { hits.push(name + q.url); r.setHeader('content-type', 'text/html'); r.setHeader('access-control-allow-origin', '*'); r.end('<p>ok'); }).listen(0, () => done({ port: (s.address() as { port: number }).port, close: () => s.close() })); });
  const [home, away] = await Promise.all([serve('home'), serve('away')]), b = await chromium.launch();
  try {
    const c = await b.newContext(); await stayHome(c, `http://localhost:${home.port}`); const p = await c.newPage();
    await p.goto(`http://localhost:${home.port}/`);
    assert.equal(await p.evaluate((u) => fetch(u).then(() => 'reached', () => 'stopped'), `http://localhost:${away.port}/x`), 'stopped');
    await assert.rejects(p.goto(`http://localhost:${away.port}/y`));
    assert.ok(!hits.some((h) => h.startsWith('away')));
  } finally { await b.close(); home.close(); away.close(); }
});
