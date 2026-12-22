// The documents people and agents read: map.md and findings.md, made from knowledge.json.
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Finding, Knowledge } from './store.ts';

const ME = fileURLToPath(new URL('../run.ts', import.meta.url)).replace(homedir(), '~');
const cell = (s: string | undefined) => (s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
const RANK: Record<string, number> = { high: 0, medium: 1, low: 2 }, SURE: Record<string, number> = { confirmed: 0, plausible: 1, unclear: 2 };
const severity = (f: Finding) => f.check?.severity ?? f.severity;
const verdict = (f: Finding) => (f.check ? `${f.check.verdict}, ${f.check.evidence}` : 'not checked');
export const openFindings = (k: Knowledge): Finding[] => k.findings.filter((f) => f.status === 'open').sort((a, b) => (SURE[a.check?.verdict ?? 'unclear'] ?? 2) - (SURE[b.check?.verdict ?? 'unclear'] ?? 2) || RANK[severity(a)]! - RANK[severity(b)]!);

const head = (title: string, k: Knowledge) => { const r = k.runs.at(-1); return `# ${title}\n\nWritten by tutkija, a maintainer that runs on a language model. It reads the code and uses a running copy; it never changes\ncode. Made from \`knowledge.json\`: do not edit by hand.${r ? ` Last run ${r.at.slice(0, 16).replace('T', ' ')} UTC at commit ${r.commit.slice(0, 8)}, model ${r.model}${r.copyRunning ? '' : ', without a running copy'}.` : ''}\n`; };

/** Which role opens which page, when there is more than one. Pages that all of them open are left out. */
function access(k: Knowledge): string {
  const list = (k.pages?.access ?? []).filter((a) => Object.values(a.opens).some((x) => !x)), roles = Object.keys(list[0]?.opens ?? {});
  return list.length ? `\n## Who opens which page\n\nPages that only some roles open, asked by code:\n\n| page | ${roles.join(' | ')} |\n|---|${roles.map(() => '---|').join('')}\n${list.map((a) => `| ${cell(a.page)} | ${roles.map((r) => (a.opens[r] ? 'opens' : '')).join(' | ')} |`).join('\n')}\n` : '';
}

export function renderMap(name: string, k: Knowledge): string {
  const o = k.overview?.overview;
  if (!o) return `${head(`${name}: map`, k)}\nNot drawn yet.\n${access(k)}`;
  const rules = k.sessions.flatMap((s) => (s.result?.rules ?? []).filter((r) => !k.parts.some((p) => p.rules.some((x) => x.id === r.id))));
  const broken = (id: string) => k.findings.filter((f) => f.status === 'open' && f.breaks === id).map((f) => f.id).join(', ');
  return `${head(`${name}: map`, k)}
Read this before changing the code. The sources were checked to exist, the claims come from a model: look at the source
before you rely on one. What is broken is in [findings.md](findings.md).

${o.purpose}

**Users:** ${o.users}

## Parts

| id | part | does | files |
|---|---|---|---|
${o.parts.map((p, i) => `| O${i + 1} | ${cell(p.name)} | ${cell(p.does)} | ${p.files.map((f) => `\`${f}\``).join(', ')} |`).join('\n')}

## Main loop

${o.loop.map((s, i) => `${i + 1}. ${s.replace(/^\d+[.)]\s*/, '')}`).join('\n')}
${access(k)}
## Actions

| where | action | changes | sources |
|---|---|---|---|
${o.actions.map((a) => `| ${cell(a.where)} | ${cell(a.action)} | ${cell(a.changes)} | ${a.sources.join(', ')} |`).join('\n')}

## How each part works
${k.parts.map((p) => `
### ${p.names.join(', ')}

${p.result.job}

${p.result.works.map((w, i) => `${i + 1}. ${w.step.replace(/^\d+[.)]\s*/, '')} (${w.sources.join(', ')})`).join('\n')}
${p.result.data.length ? `\n**Data**\n\n${p.result.data.map((d) => `- ${d.what}: ${d.life} (${d.sources.join(', ')})`).join('\n')}\n` : ''}${p.result.careful.length ? `\n**Careful**\n\n${p.result.careful.map((c) => `- ${c.what} (${c.sources.join(', ')})`).join('\n')}\n` : ''}
| rule | must be true | from | holds | sources |
|---|---|---|---|---|
${p.rules.filter((r) => r.holds !== 'not a rule').map((r) => `| ${r.id} | ${cell(r.rule)} | ${r.from} | ${r.holds ?? 'not tested'}${broken(r.id) ? ` (${broken(r.id)})` : ''} | ${r.sources.join(', ')} |`).join('\n')}
`).join('') || '\nNot studied yet.\n'}
## Other rules

What the examiners took to be true besides, and whether it held when they looked.

| rule | holds | sources |
|---|---|---|
${rules.map((r) => `| ${cell(r.rule)} | ${r.holds} | ${r.sources.join(', ')} |`).join('\n')}

## Where use stops or gets hard

${o.stops.map((s) => `- ${s.what} (${s.sources.join(', ')})`).join('\n') || 'Nothing noted.'}

## Settled questions

${k.questions.filter((q) => q.status === 'settled').map((q) => `- **${q.id}** ${q.question}\n  ${q.answer}`).join('\n') || 'None.'}
`;
}

const detail = (f: Finding) => `### ${f.id}. ${f.title}

${severity(f)}, ${f.kind}; ${verdict(f)}; first seen ${f.first.slice(0, 10)}${f.seen > 1 ? `, seen ${f.seen} times` : ''}

- Where: ${f.sources.join(', ')}
${f.breaks ? `- Breaks the rule ${f.breaks} of the map\n` : ''}- Steps: ${f.steps}
- Expected: ${f.expected}
- Actual: ${f.actual}
- Proposal: ${f.proposal}
${f.check?.proposalProblem ? `- **The proposal has a problem:** ${f.check.proposalProblem}\n` : ''}${f.check ? `- Check: ${f.check.proof}\n` : ''}${f.history.length ? `- History: ${f.history.map((h) => `${h.at.slice(0, 10)} ${h.what}`).join('; ')}\n` : ''}`;

export function renderFindings(name: string, k: Knowledge): string {
  const open = openFindings(k), closed = k.findings.filter((f) => f.status !== 'open'), owner = k.questions.filter((q) => q.status !== 'settled'), last = k.runs.at(-1);
  return `${head(`${name}: findings`, k)}
A second session tried to refute each finding. *confirmed, observed*: made to happen in a running copy. *confirmed, proven*: followed
in the code. *plausible*: only looks so. What code saw on the pages needs no such check, and closes by itself when it is gone. Look at the place yourself before you fix. After a fix:

\`\`\`sh
node ${ME} <this project> --set M4 fixed "<commit>"     # or: wontfix "<why>", refuted "<why>"
\`\`\`

The next run checks a fixed one again when its files have changed, and opens it if the problem is still there.

## Open: ${open.length}

| id | severity | kind | what | check |
|---|---|---|---|---|
${open.map((f) => `| ${f.id} | ${severity(f)} | ${f.kind} | ${cell(f.title)} | ${verdict(f)} |`).join('\n')}

## Questions for the owner

${owner.map((q) => `- **${q.id}** ${q.answer ?? q.question} (${q.sources.join(', ')})`).join('\n') || 'None.'}

## Details

${open.map(detail).join('\n')}
## Closed: ${closed.length}

| id | status | what | why |
|---|---|---|---|
${closed.map((f) => `| ${f.id} | ${f.status} | ${cell(f.title)} | ${cell((f.history.at(-1)?.what ?? f.check?.proof ?? '').slice(0, 300))} |`).join('\n')}

## Coverage

${k.sessions.map((s) => `- ${s.lens}: ${s.area.split('\n')[0]!.slice(0, 160)} (${s.at.slice(0, 10)}, ${s.commit.slice(0, 8)})${s.result?.notExamined.length ? `. Not examined: ${s.result.notExamined.join('; ')}` : ''}`).join('\n') || 'Nothing examined yet.'}
${last?.failed.length ? `\nDid not finish in the last run: ${last.failed.join(', ')}.\n` : ''}`;
}
export function writeDocuments(project: string, name: string, k: Knowledge): void {
  writeFileSync(join(project, 'maintenance', 'map.md'), renderMap(name, k));
  writeFileSync(join(project, 'maintenance', 'findings.md'), renderFindings(name, k));
}
