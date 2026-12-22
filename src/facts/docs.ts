// Names in the documents that the code no longer has.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { cut } from '../log.ts';
import type { Files } from '../safety.ts';

/** Every `quoted` name, path and route in the living documents, and whether it still appears in the code. */
export function docFacts(files: Files, notDescribing: string[]): string {
  const all = files.list(), read = (f: string) => readFileSync(join(files.root, f), 'utf8');
  const code = all.filter((f) => /\.(ts|tsx|js|mjs|css|html|hbs|ejs|json|sql|toml|ya?ml|sh|py)$|(^|\/)Dockerfile$/.test(f) && !/^(docs|given|tests\/fixtures)\//.test(f) && !/\.min\.js$/.test(f)).map(read).join('\n');
  const docs = all.filter((f) => /\.md$/.test(f) && !/^(BRIEF|AGENTS|maintenance\/|eval\/|given\/|palaute\/|docs\/(plans|reports|research)\/)/.test(f) && !notDescribing.some((n) => f.startsWith(n)));
  // A name in a document may climb with "..": nothing outside the copy is asked about.
  const there = (p: string) => !relative(files.root, p).startsWith('..') && existsSync(p);
  const names = new Set(all.map((f) => f.split('/').at(-1)!)), out: string[] = []; let checked = 0;
  for (const d of docs) read(d).split('\n').forEach((l, i) => {
    for (const m of l.matchAll(/`([^`\s][^`]{1,60})`/g)) {
      const t = m[1]!.trim(), name = t.replace(/^(GET|POST)\s+/, '').replace(/\(.*$/, '').replace(/[?#].*$/, '');
      if (!/^[\w./-]+$/.test(name) || name.length < 3 || /^\d/.test(name) || /^(true|false|null|bun|npm|git)$/.test(name) || /^data\//.test(name)) continue;
      // Commands, hidden files and skills are not names in the code.
      if (name.startsWith('.') || files.hidden(name) || existsSync(join(files.root, '.claude', 'skills', name))) continue;
      checked++;
      // A path may be written from the root, from src, as served from public, from the document's folder, or as a bare name.
      const path = /\.(ts|js|css|md|json|hbs|ejs|toml|ya?ml)$/.test(name) ? ['', 'src', 'public', 'views', 'src/views', dirname(d)].some((dir) => there(join(files.root, dir, name.replace(/^\//, '')))) || (!name.includes('/') && names.has(name)) : undefined;
      if (path === false || (path === undefined && !code.includes(name.replace(/\/+$/, '').split('/').at(-1)!))) out.push(`${d}:${i + 1}: \`${t}\` ${path === false ? 'no such file' : 'not found in the code'}`);
    }
  });
  return `${checked} names checked in ${docs.length} documents, ${out.length} not found:\n${cut(out.join('\n'), 8000)}`;
}
