import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { isHome, modelConfig } from '../src/model.ts';
import { checkChromium, checkCommands, checkModel, checkNode } from '../src/preflight.ts';
import { run } from '../src/process.ts';
import { parseTarget } from '../src/target.ts';

const top = mkdtempSync(join(tmpdir(), 'tutkija-')), project = join(top, 'app'), cli = join(import.meta.dirname, '..', 'src', 'run.ts');
after(() => rmSync(top, { recursive: true, force: true }));
const tutkija = (args: string[], env: Record<string, string> = {}) => run([process.execPath, cli, project, ...args], { cwd: top, env: { PATH: process.env.PATH!, HOME: process.env.HOME!, TUTKIJA_PORT: '8159', ...env } });

// A small application with a login, a database and an .env that would lead it to the wrong one.
mkdirSync(join(project, 'src'), { recursive: true });
const put = (f: string, t: string) => writeFileSync(join(project, f), t);
put('package.json', JSON.stringify({ name: 'app', description: 'A list of things.', scripts: { start: 'node src/server.js' } }));
put('README.md', '# app\n\nA list of things. The old `goneFunction` is used.\n');
put('people.csv', 'real,data\n'); put('.env', 'APP_DB=/somewhere/else\n');
put('src/server.js', `const{DatabaseSync}=require('node:sqlite'),http=require('node:http');
const db=new DatabaseSync(process.env.APP_DB??'dev.db');db.exec('create table if not exists things(a)');
http.createServer((q,r)=>{let b='';q.on('data',d=>b+=d).on('end',()=>{r.setHeader('content-type','text/html');
if(q.url==='/login'&&q.method==='POST'){const ok=b.includes('pass=test');r.writeHead(302,{location:ok?'/':'/login',...(ok?{'set-cookie':'s=1; Path=/'}:{})});return r.end()}
if(q.url==='/login')return r.end('<form method=post><input name=user><input name=pass><button>Go</button></form>');
if(q.url==='/env')return r.end(JSON.stringify(process.env));
if(!/s=1/.test(q.headers.cookie??'')){r.writeHead(302,{location:'/login'});return r.end()}
r.end('<h1>Things</h1>'+db.prepare('select count(*) n from things').get().n)})}).listen(process.env.PORT);`);
const git = async (...a: string[]) => { const r = await run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: project }); assert.equal(r.code, 0, r.out); };
await git('init', '-q'); await git('add', '-A'); await git('commit', '-qm', 'x');
const at = join(project, 'maintenance', 'tutkija.json');

test('checks say how to fix', async () => {
  assert.match(checkNode('22.18.0').fix!, /22\.19/); assert.ok(checkNode('22.19.0').ok); assert.ok(!checkNode('20.20.0').ok);
  assert.match((await checkModel(modelConfig({}))).fix!, /TUTKIJA_LLM/);
  assert.match((await checkModel({ url: 'https://api.example.com/v1', id: 'x', key: undefined, hosted: true, window: 1 })).fix!, /TUTKIJA_API_KEY/);
  assert.ok(isHome('http://192.168.1.2:8090/v1') && isHome('http://localhost:1/v1') && !isHome('https://api.openai.com/v1') && !isHome('http://10.example.com'));
  assert.ok((await checkChromium()).ok);
});
test('a program that is not on PATH is found before the copy is made', () => {
  assert.equal(checkCommands([['node', 'a.js'], ['./own']])?.ok, true);
  const c = checkCommands([['node', 'a.js'], ['no-such-program']]);
  assert.equal(c?.ok, false); assert.match(c!.note, /no-such-program/); assert.ok(!/node/.test(c!.note));
  assert.equal(checkCommands([['node', 'a.js']], '')?.ok, false);
});
test('a target with a mistake says where it is', () => {
  const base = { name: 'a', about: 'b' };
  assert.throws(() => parseTarget(JSON.stringify({ ...base, hidden: [] })), /hidden/);
  assert.throws(() => parseTarget(JSON.stringify({ ...base, hide: ['../x'] })), /inside the project/);
  assert.throws(() => parseTarget(JSON.stringify({ ...base, copy: { start: ['x'], database: { type: 'sqlite' } } })), /either env or at/);
});
test('the first run writes a draft and the second does not use it', async () => {
  const r = await tutkija([]); assert.equal(r.code, 0, r.out);
  const d = JSON.parse(readFileSync(at, 'utf8')); assert.equal(d.draft, true); assert.deepEqual(d.hide, ['people.csv']); assert.deepEqual(d.copy.database, { type: 'sqlite', env: 'APP_DB' });
  const again = await tutkija(['--check']); assert.equal(again.code, 1); assert.match(again.out, /still a draft/);
});
const target = { name: 'app', about: 'A list.', documents: ['README.md'], hide: ['people.csv'], copy: { start: ['node', 'src/server.js'], env: {} as Record<string, string>, health: '/login', database: { type: 'sqlite', env: 'APP_DB' }, login: { path: '/login', steps: [{ user: 'me', pass: 'test' }], check: '/' } } };
test('a check starts the copy with its own data, logs in and leaves nothing behind', async () => {
  writeFileSync(at, JSON.stringify(target));
  const before = readdirSync(project), r = await tutkija(['--check'], { HOST_SECRET: 'do-not-pass' });
  assert.equal(r.code, 0, r.out); assert.match(r.out, /uses the database of the run/); assert.match(r.out, /login: \/ opens/); assert.match(r.out, /checks passed/);
  assert.deepEqual(readdirSync(project), before);
  assert.match((await tutkija(['--tool', 'request', '--input', '{"method":"GET","path":"/"}'])).out, /200 .*\nThings 0/);
  const env = (await tutkija(['--tool', 'request', '--input', '{"method":"GET","path":"/env"}'], { HOST_SECRET: 'do-not-pass' })).out; assert.ok(!env.includes('do-not-pass')); assert.match(env, /"PORT":"8159"/);
  assert.match((await tutkija(['--tool', 'doc_facts'])).out, /goneFunction/);
  assert.match((await tutkija(['--tool', 'read_file', '--input', '{"path":"people.csv"}'])).out, /no such file/);
});
test('the wrong database variable is refused', async () => {
  writeFileSync(at, JSON.stringify({ ...target, copy: { ...target.copy, database: { type: 'sqlite', env: 'WRONG' } } }));
  const r = await tutkija(['--check']); assert.equal(r.code, 1); assert.match(r.out, /not the database of the run/);
});
test('a wrong login is told', async () => {
  writeFileSync(at, JSON.stringify({ ...target, copy: { ...target.copy, login: { ...target.copy.login, steps: [{ user: 'me', pass: 'no' }] } } }));
  const r = await tutkija(['--check']); assert.equal(r.code, 1); assert.match(r.out, /leads to \/login after the login/);
});
test('without Chromium the run stops with the command that fixes it', async () => {
  writeFileSync(at, JSON.stringify(target)); const empty = join(top, 'none'); mkdirSync(empty);
  const r = await tutkija(['--check'], { PLAYWRIGHT_BROWSERS_PATH: empty }); assert.equal(r.code, 1);
  assert.match(r.out, /PROBLEM chromium[\s\S]*npx playwright install --with-deps chromium/); assert.ok(!/copy:/.test(r.out));
  assert.equal((await tutkija(['--check', '--readers'], { PLAYWRIGHT_BROWSERS_PATH: empty })).code, 0);
});
test('nothing is left in tulokset', () => { const t = join(import.meta.dirname, '..', 'tulokset'); assert.ok(!existsSync(t) || !readdirSync(t).some((d) => d.startsWith('app-'))); });
