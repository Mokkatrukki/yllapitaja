// What code sees on the pages: a small application with two roles, and one that is made in the browser. No model.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Knowledge } from '../src/knowledge/store.ts';
import { cannotClose } from '../src/net.ts';
import { access, pattern } from '../src/pages.ts';
import { run } from '../src/process.ts';
import { parseTarget } from '../src/target.ts';

const top = mkdtempSync(join(tmpdir(), 'tutkija-')), cli = join(import.meta.dirname, '..', 'src', 'run.ts'), runs = join(import.meta.dirname, '..', 'tulokset');
after(() => { rmSync(top, { recursive: true, force: true }); for (const d of existsSync(runs) ? readdirSync(runs) : []) if (/^pagesapp(-two|-spa)?-\d{8}-/.test(d)) rmSync(join(runs, d), { recursive: true, force: true }); });
const network = (await cannotClose()) ? 'open' : 'closed';
async function app(name: string, server: string, copy: object) {
  const project = join(top, name); mkdirSync(join(project, 'src'), { recursive: true }); mkdirSync(join(project, 'maintenance'));
  writeFileSync(join(project, 'src/server.cjs'), server); writeFileSync(join(project, 'maintenance/tutkija.json'), JSON.stringify({ name, about: 'Wishes.', copy: { start: ['node', 'src/server.cjs'], network, ...copy } }));
  const git = async (...a: string[]) => { const r = await run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: project }); assert.equal(r.code, 0, r.out); };
  const commit = async () => { await git('add', '-A'); await git('commit', '-qm', 'x'); }; await git('init', '-q'); await commit();
  // No model is named: these runs must not need one.
  const tutkija = async (...args: string[]) => { const r = await run([process.execPath, cli, project, ...args], { cwd: top, env: { PATH: process.env.PATH!, HOME: process.env.HOME!, TUTKIJA_PORT: '8160' } }); assert.equal(r.code, 0, r.out); return r.out; };
  return { project, commit, tutkija, read: (f: string) => readFileSync(join(project, 'maintenance', f), 'utf8'), book: () => JSON.parse(readFileSync(join(project, 'maintenance/knowledge.json'), 'utf8')) as Knowledge };
}
const PICTURE = '<img class="lonely-picture" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
const SERVER = `const http=require('node:http');
http.createServer((q,r)=>{let b='';q.on('data',d=>b+=d).on('end',()=>{const who=/who=(\\w+)/.exec(q.headers.cookie??'')?.[1],page=t=>r.end('<!doctype html><html lang=en><title>Wishes</title><main>'+t+'</main>');r.setHeader('content-type','text/html');
if(q.url==='/login'&&q.method==='POST'){r.writeHead(302,{location:'/','set-cookie':'who='+/user=(\\w+)/.exec(b)[1]+'; Path=/'});return r.end()}
if(q.url==='/login')return page('<form method=post><label>Name <input name=user></label><button>Go</button></form>');
if(!who){r.writeHead(302,{location:'/login'});return r.end()}
if(q.url==='/admin')return page('<h1>Admin</h1>');
if(q.url!=='/'){r.statusCode=404;return page('no')}
page('<h1>Wishes</h1>${PICTURE}<input name=note placeholder="0-5"><div style="width:900px">wide</div>'+(who==='boss'?'<a href=/admin>Admin</a>':'')+'<script>console.error("broken thing 42")</script>')})}).listen(process.env.PORT);`;
const wishes = await app('pagesapp', SERVER, { health: '/login', login: { role: 'boss', path: '/login', steps: [{ user: 'boss' }], check: '/admin' }, roles: [{ role: 'child', path: '/login', steps: [{ user: 'child' }], check: '/' }] });
const by = (m: string) => wishes.book().findings.find((f) => f.machine?.startsWith(m))!;

test('code alone finds faults on the pages of every role, without a model', async () => {
  const out = await wishes.tutkija('--only', 'pages'); assert.match(out, /as boss, child, visitor/);
  assert.match(by('axe:image-alt').sources[0]!, /^src\/server\.cjs:\d+$/); assert.equal(by('axe:image-alt').check!.verdict, 'confirmed'); assert.equal(by('bare-field').kind, 'accessibility');
  assert.match(by('console:').title, /broken thing 42/); assert.ok(by('wide:/'));
  assert.deepEqual(wishes.book().pages!.access.find((a) => a.page === '/admin'), { page: '/admin', found: ['boss'], opens: { boss: true, child: true, visitor: false } });
  assert.match(wishes.read('map.md'), /## Who opens which page[\s\S]*\| \/admin \| opens \| opens \|  \|/); assert.match(wishes.read('findings.md'), /image-alt/);
});
test('a fault keeps its id, a decision stays, and what is not seen any more is closed', async () => {
  const n = wishes.book().findings.length, picture = by('axe:image-alt').id, wide = by('wide:/').id;
  await wishes.tutkija('--set', wide, 'wontfix', 'an old page');
  writeFileSync(join(wishes.project, 'src/server.cjs'), SERVER.replace(PICTURE, '')); await wishes.commit(); await wishes.tutkija('--only', 'pages');
  assert.equal(wishes.book().findings.length, n); assert.deepEqual([by('axe:image-alt').id, by('axe:image-alt').status, by('wide:/').status, by('bare-field').status], [picture, 'gone', 'wontfix', 'open']);
});
test('only the newest runs of the same project are kept', async () => {
  const old = Array.from({ length: 6 }, (_, i) => `pagesapp-20200101-00000${i}`), other = 'pagesapp-two-20200101-000000';
  for (const d of [...old, other]) mkdirSync(join(runs, d), { recursive: true });
  await wishes.tutkija('--only', 'pages');
  const left = readdirSync(runs).filter((d) => /^pagesapp-\d{8}-/.test(d)); assert.equal(left.length, 5); assert.ok(!left.includes(old[0]!)); assert.ok(existsSync(join(runs, other)));
  assert.ok(!existsSync(join(runs, left.at(-1)!, 'copy')));
});
test('a page made in the browser is examined as it is seen, and its empty shell tells nothing about access', async () => {
  const spa = await app('pagesapp-spa', `require('node:http').createServer((q,r)=>{if(q.url==='/api')return setTimeout(()=>r.end('late'),400);if(q.url==='/health')return r.end('ok');r.setHeader('content-type','text/html');
r.end('<!doctype html><html lang=en><title>t</title><main id=m></main><script>fetch("/api").then(x=>x.text()).then(t=>{m.innerHTML="<h1>"+t+"</h1><a href=/more>More</a>"+(location.pathname==="/more"?"<img src=data:, class=late-picture>":"")})</script>')}).listen(process.env.PORT)`, { health: '/health' });
  await spa.tutkija('--only', 'pages'); const k = spa.book();
  assert.ok(k.pages!.seen.some((p) => p.page === '/more')); assert.ok(k.findings.some((f) => f.machine === 'axe:image-alt'));
  const answer = (body: string, status = 200) => ({ status, body, location: null, type: null, ms: 1 }), visits = new Map([['/a', { page: '/a', status: 200, roles: ['boss'] }]]);
  const shell = { roles: ['boss', 'visitor'], ask: async () => answer('shell') }, real = { roles: ['boss', 'visitor'], ask: async (_: string, p: string) => (p === '/a' ? answer('a') : answer('no', 404)) };
  assert.deepEqual(await access(shell as never, visits), []); assert.equal((await access(real as never, visits)).length, 1);
});
test('two logins need two names, and an address is the same without its numbers', () => {
  const login = { path: '/l', steps: [{ a: 'b' }], check: '/' }, target = (copy: object) => () => parseTarget(JSON.stringify({ name: 'a', about: 'b', copy: { start: ['a'], ...copy } }));
  assert.throws(target({ login, roles: [{ role: 'user', ...login }] }), /same role/); assert.throws(target({ login: { role: 'visitor', ...login } }), /has not logged in/); assert.throws(target({ roles: [{ role: 'x', ...login }] }), /needs copy\.login/);
  assert.equal(pattern('/users/12/edit?x=1'), '/users/:n/edit');
});
