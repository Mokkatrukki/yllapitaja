// Facts about the libraries: declared, installed, newest, used where, and what the audit says.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cut } from '../log.ts';
import { run } from '../process.ts';
import type { Files } from '../safety.ts';

/** `project` is the real project: its installed versions and its lock file are read, nothing is changed. */
export async function libraries(files: Files, project: string): Promise<string> {
  if (!existsSync(join(files.root, 'package.json'))) return 'no package.json';
  const pkg = JSON.parse(readFileSync(join(files.root, 'package.json'), 'utf8')), lock = ['bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'package-lock.json'].find((f) => existsSync(join(files.root, f)));
  const tool = lock?.startsWith('bun') ? 'bun' : lock?.startsWith('pnpm') ? 'pnpm' : 'npm';
  const ask = (...a: string[]) => run([tool, ...a], { cwd: project, timeoutMs: 90_000 }).then((r) => r.out, (e) => (e as Error).message);
  const newest = new Map<string, string>();
  if (tool === 'bun') for (const m of (await ask('outdated')).matchAll(/^\| *(\S+?)(?: \(dev\))? *\| *(\S+) *\| *(\S+) *\| *(\S+) *\|$/gm)) newest.set(m[1]!, m[4]!);
  else try { const o = await ask('outdated', tool === 'pnpm' ? '--format=json' : '--json'); for (const [k, x] of Object.entries<{ latest: string }>(JSON.parse(o.slice(o.indexOf('{'))))) newest.set(k, x.latest); } catch { /* nothing is outdated, or the registry does not answer */ }
  const code = files.list().filter((f) => /\.(ts|tsx|js|mjs|cjs|css|html|hbs|ejs)$/.test(f)), text = new Map(code.map((f) => [f, readFileSync(join(files.root, f), 'utf8')]));
  const rows = (['dependencies', 'devDependencies'] as const).flatMap((group) => Object.entries<string>(pkg[group] ?? {}).map(([name, range]) => {
    const at = join(project, 'node_modules', name, 'package.json'), installed = existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')).version : 'not installed';
    const re = new RegExp(`['"\`/]${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?:/[^'"\`]*)?['"\`]`), used = code.filter((f) => re.test(text.get(f)!));
    return `${group === 'devDependencies' ? 'dev ' : ''}${name}: declared ${range}, installed ${installed}, newest ${newest.get(name) ?? installed}; used in ${used.length} files${used.length ? `: ${used.slice(0, 6).join(', ')}` : ''}`;
  }));
  return cut(`Package manager: ${tool}; engines ${JSON.stringify(pkg.engines ?? {})}; lock file: ${lock ?? 'none'}\n\n${rows.join('\n')}\n\nScripts:\n${Object.entries<string>(pkg.scripts ?? {}).map(([k, s]) => `${k}: ${s}`).join('\n')}\n\n${tool} audit:\n${(await ask('audit')).trim()}`, 12_000);
}
