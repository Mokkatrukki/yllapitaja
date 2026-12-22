// The first run on a project: a draft of maintenance/tutkija.json from what the files show, without a model.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { run } from './process.ts';
import { hiddenByDefault } from './safety.ts';
import { targetPath } from './target.ts';

export async function writeDraft(project: string): Promise<{ path: string; notes: string[] }> {
  const ls = await run(['git', 'ls-files', '-z', '.'], { cwd: project });
  if (ls.code !== 0) throw new Error(`${project} is not in a git repository: tutkija examines a commit`);
  const files = ls.out.split('\0').filter((f) => f && existsSync(join(project, f))), notes: string[] = [];
  const read = (f: string) => readFileSync(join(project, f), 'utf8');
  let pkg: any = {};
  if (files.includes('package.json')) try { pkg = JSON.parse(read('package.json')); } catch (e) { throw new Error(`package.json is not valid JSON: ${(e as Error).message}`); }
  const readme = files.find((f) => /^readme\.md$/i.test(f));
  const intro = readme ? read(readme).split(/\n\s*\n/).map((p) => p.trim()).find((p) => /^[A-Za-zÀ-ž]/.test(p))?.replace(/\s+/g, ' ') : undefined;

  const code = files.filter((f) => /\.(ts|js|mjs|cjs)$/.test(f) && !/(^|\/)(tests?|__tests__|e2e)\/|\.(test|spec)\.|\.min\.js$/.test(f) && !hiddenByDefault(f)).map(read).join('\n');
  const names = new Set([...code.matchAll(/\b(?:process|Bun|import\.meta)\.env\.([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]!));
  const url = [...names].find((n) => /^(DATABASE_URL|POSTGRES(QL)?_UR[IL]|PG_?URL)$/.test(n)), file = [...names].find((n) => /(DATABASE|DB|SQLITE)(_?(PATH|FILE))?$/.test(n));
  const postgres = Boolean(pkg.dependencies?.pg ?? pkg.dependencies?.postgres), runner = files.some((f) => /^bun\.lockb?$/.test(f)) ? 'bun' : 'npm';
  const script = ['start', 'dev'].find((s) => pkg.scripts?.[s]);
  const secrets = [...names].filter((n) => /SECRET|_KEY$|TOKEN/.test(n)).map((n) => [n, 'tutkija-test-value-not-a-secret']);
  // Tracked files that look like data: a person decides whether they are test data or must stay hidden.
  const hide = [...new Set(files.filter((f) => /\.(xlsx?|csv|docx?|pdf|sql\.gz|parquet)$/i.test(f) && !/(^|\/)(tests?|fixtures|node_modules)\//.test(f)).map((f) => (dirname(f) === '.' ? f : dirname(f))))].filter((d, _, all) => !all.some((o) => o !== d && d.startsWith(`${o}/`)) && d !== 'src');

  if (!script) notes.push('No start script found: add "copy" by hand, or leave it out for a run that only reads.');
  if (postgres || url) notes.push('Postgres: the draft uses a throwaway container. Name your migrate and seed commands in copy.setup.');
  else if (file) notes.push(`SQLite through ${file}: name your migrate and seed commands in copy.setup, or a test database in copy.database.seed.`);
  else if (pkg.dependencies?.['better-sqlite3'] || /bun:sqlite|node:sqlite/.test(code)) notes.push('SQLite is used but no variable gives its path: set copy.database.at to the path the application uses.');
  if (/passport|\/login\b/.test(code)) notes.push('There seems to be a login: add copy.login (path, steps, check) with test credentials.');
  if (hide.length) notes.push(`hide: ${hide.join(', ')} hold documents or tables. Keep every path with real data in hide.`);

  const draft = {
    draft: true, name: (pkg.name ?? basename(project)).toLowerCase().replace(/^@[^/]+\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project',
    about: `${pkg.description ?? intro ?? 'TODO: what the application is for.'} TODO: who uses it, and what is different in a test copy.`,
    person: 'TODO: the person who uses it: who, where, with what device, what they want and how much time they have.',
    documents: files.filter((f) => /^(readme|spec|claude|agents|design|user-stories|docs\/(spec|arch|decisions))\.md$/i.test(f)), hide, notDescribing: files.filter((f) => /^(changelog|muutosloki)\.md$/i.test(f)),
    ...(script ? { copy: {
      start: [runner, 'run', script], env: Object.fromEntries(secrets), health: /['"`]\/health['"`]/.test(code) ? '/health' : '/',
      ...(postgres || url ? { database: { type: 'postgres', env: url ?? 'DATABASE_URL', container: 'postgres:16' } } : file ? { database: { type: 'sqlite', env: file } } : {}),
    } } : {}),
  };
  const path = targetPath(project);
  mkdirSync(dirname(path), { recursive: true });
  try { writeFileSync(path, `${JSON.stringify(draft, null, 2)}\n`, { flag: 'wx' }); }
  catch (e) { throw (e as NodeJS.ErrnoException).code === 'EEXIST' ? new Error(`${path} is there but cannot be read (a link that leads nowhere?): remove it`) : e; }
  return { path, notes };
}
