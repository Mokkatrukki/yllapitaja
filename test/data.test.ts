import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { runDatabase } from '../src/data.ts';
import { killGroup, run } from '../src/process.ts';

const top = mkdtempSync(join(tmpdir(), 'tutkija-')), project = join(top, 'project'), dir = join(top, 'run');
after(() => rmSync(top, { recursive: true, force: true }));
mkdirSync(project); mkdirSync(join(dir, 'copy'), { recursive: true });
const dev = new DatabaseSync(join(project, 'dev.db')); dev.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (a); INSERT INTO t VALUES ('seed')");
const place = { run: 'demo-20261216-120000', dir, copy: join(dir, 'copy'), project };

test('SQLite: made from the seed, saved, changed and put back; the seed stays as it was', async () => {
  const d = runDatabase({ type: 'sqlite', env: 'DB', seed: 'dev.db' }, place), file = d.env().DB!;
  await d.create(); await d.own(); await d.save('start');
  const w = new DatabaseSync(file); w.exec("INSERT INTO t VALUES ('changed')"); w.close();
  assert.equal((await d.query('SELECT count(*) AS n FROM t')).rows.length, 1);
  assert.deepEqual((await d.query('SELECT a FROM t')).rows.length, 2);
  await d.restore('start'); await d.own();
  assert.deepEqual((await d.query('SELECT a FROM t')).rows.map((r: any) => r.a), ['seed']);
  await assert.rejects(d.query("INSERT INTO t VALUES ('x')"), /readonly/);
  await assert.rejects(d.query('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT count(*) FROM c'), /stopped after/);
  assert.equal(dev.prepare('SELECT count(*) AS n FROM t').get()!.n, 1);
  assert.equal(dev.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'tutkija_run'").get()!.n, 0);
  await d.drop(); assert.ok(!existsSync(file));
});
test('SQLite: a database of another run or of nobody is refused', async () => {
  const d = runDatabase({ type: 'sqlite', at: 'app.db' }, place), file = join(place.copy, 'app.db');
  new DatabaseSync(file).close(); writeFileSync(file, ''); await assert.rejects(d.own(), /refusing/);
  await d.create(); await d.own();
  await assert.rejects(runDatabase({ type: 'sqlite', at: 'app.db' }, { ...place, run: 'other' }).own(), /refusing/);
});
test('SQLite: a copy that opens the developer\'s database is caught', { skip: !existsSync('/proc/self/fd') }, async () => {
  const d = runDatabase({ type: 'sqlite', env: 'DB' }, place); await d.create();
  const open = async (path: string) => {
    const p = spawn(process.execPath, ['-e', `const{DatabaseSync:D}=require('node:sqlite');globalThis.d=new D(${JSON.stringify(path)});d.prepare('select count(*) from sqlite_master').get();console.log('open');setInterval(()=>{},1e3)`], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise((r) => p.stdout!.once('data', r)); return p.pid!;
  };
  const wrong = await open(join(project, 'dev.db')), right = await open(d.env().DB!);
  try { await assert.rejects(d.verify(wrong), /another database open/); assert.match(await d.verify(right), /uses the database of the run/); } finally { killGroup(wrong); killGroup(right); }
});

const image = await run(['docker', 'image', 'inspect', 'postgres:16'], { cwd: top }).then((r) => r.code === 0, () => false);
test('Postgres: a throwaway server, seed, snapshot, restore, read only, dropped', { skip: !image && 'no postgres:16 image here' }, async () => {
  writeFileSync(join(project, 'seed.sql'), "CREATE TABLE t (a text);\nINSERT INTO t VALUES ('seed');\n");
  const d = runDatabase({ type: 'postgres', env: 'DATABASE_URL', container: 'postgres:16', seed: 'seed.sql' }, place);
  try {
    await d.create(); await d.save('start');
    const { default: pg } = await import('pg'), c = new pg.Client({ connectionString: d.env().DATABASE_URL }); c.on('error', () => {});
    await c.connect(); await c.query("INSERT INTO t VALUES ('changed')");
    assert.match(await d.verify(0), /uses the database of the run/);
    assert.equal((await d.query('SELECT a FROM t')).rows.length, 2);
    await d.restore('start');
    assert.deepEqual((await d.query('SELECT a FROM t')).rows, [{ a: 'seed' }]);
    await assert.rejects(d.query("INSERT INTO t VALUES ('x')"), /read-only|permission/);
    await assert.rejects(d.query("SELECT pg_read_file('/etc/passwd')"), /permission denied/);
    await assert.rejects(d.query('SELECT 1; SELECT 2'), /multiple commands/);
    // Another process of the same run finds the server again; another run is refused.
    await runDatabase({ type: 'postgres', env: 'DATABASE_URL', container: 'postgres:16' }, place).own();
    // A server named by the target: the same one, reached through a variable.
    process.env.TUTKIJA_TEST_PG = d.env().DATABASE_URL!.replace(/\/[^/]*$/, '/postgres');
    const named = runDatabase({ type: 'postgres', env: 'DATABASE_URL', server: 'TUTKIJA_TEST_PG' }, { ...place, run: 'named-1' });
    await named.create(); await named.save('start'); await named.own();
    await assert.rejects(named.create(), /already exists/);
    await named.drop(); await assert.rejects(named.own(), /refusing/);
    await d.own();
  } finally { await d.drop(); }
  assert.notEqual((await run(['docker', 'inspect', `tutkija-${place.run}`], { cwd: top })).code, 0);
});
