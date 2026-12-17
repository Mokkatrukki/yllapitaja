// The shape of the code files: measures only, judging is the examiner's.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Files } from '../safety.ts';

const KINDS: [string, RegExp][] = [['sql', /\b(SELECT|INSERT|UPDATE|DELETE|CREATE TABLE)\b/], ['html', /html`|<\/?(div|section|article|a|p|form)\b/], ['routes', /\b(pathname|searchParams|Response\(|req\.method|(app|router)\.(get|post|use))\b/], ['browser', /\b(document|addEventListener|location\.)\b/], ['model', /\b(assistant|chat\/completions|prompt)\b/i], ['files', /\b(readFileSync|writeFileSync|Bun\.file)\b/], ['ranking', /\b(closeness|score|rank)\w*\(/]];

export function fileShape(files: Files): string {
  const code = files.list().filter((f) => /\.(ts|tsx|js|mjs)$/.test(f) && !/(^|\/)(tests?|__tests__|e2e|eval|scripts|given|vendor)\//.test(f) && !/\.(test|spec)\.\w+$|\.min\.js$/.test(f));
  const text = new Map(code.map((f) => [f, readFileSync(join(files.root, f), 'utf8')]));
  const rows = code.map((f) => {
    const t = text.get(f)!, lines = t.split('\n'), base = f.replace(/^.*\//, '').replace(/\.\w+$/, '');
    let longest = 0, name = '', start = -1, depth = 0, current = '';
    lines.forEach((l, i) => {
      const m = /^(?:export )?(?:async )?function (\w+)|^(?:export )?const (\w+) = (?:async )?(?:\([^)]*\)|\w+)(?:: [^=]+)? =>/.exec(l);
      if (m && depth === 0) { start = i; current = m[1] ?? m[2]!; }
      depth += (l.match(/{/g) ?? []).length - (l.match(/}/g) ?? []).length;
      if (start >= 0 && depth <= 0) { if (i - start + 1 > longest) { longest = i - start + 1; name = current; } start = -1; }
    });
    const re = new RegExp(`from ['"][./]+(?:[\\w-]+/)*${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.\\w+)?['"]`);
    return { f, lines: lines.length, longest, name, exports: (t.match(/^export /gm) ?? []).length, imports: (t.match(/^import /gm) ?? []).length, users: code.filter((g) => g !== f && re.test(text.get(g)!)).length, kinds: KINDS.filter(([, k]) => k.test(t)).map(([k]) => k) };
  }).sort((a, b) => b.lines - a.lines);
  const median = rows.map((r) => r.lines).sort((a, b) => a - b)[rows.length >> 1] ?? 0;
  return `${rows.length} files, median ${median} lines (functions inside classes are not measured)\nfile | lines | longest function | exports | imports | used by | kinds of work\n${rows.map((r) => `${r.f} | ${r.lines} | ${r.longest} ${r.name} | ${r.exports} | ${r.imports} | ${r.users} | ${r.kinds.join(' ')}`).join('\n')}`;
}
