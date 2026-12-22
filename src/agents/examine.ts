// One examination: one lens, one area. Faults are reported one by one, each with a line that code can check.
import { useInitialData } from '@flue/runtime';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { alike } from '../knowledge/store.ts';
import { type Files, redact } from '../safety.ts';
import type { Tool } from '../tools/reader.ts';
import { badSource, DATA_RULE, type Desk, DURABILITY, fileOf, line, sources, tidied, tidySources, useSession } from './session.ts';

export const KINDS = ['bug', 'security', 'slow', 'confusing', 'docs', 'structure', 'library', 'accessibility', 'idea'] as const;
export const SEVERITIES = ['high', 'medium', 'low'] as const;
export const Report = v.object({
  title: line('one sentence: what is wrong'),
  kind: v.picklist(KINDS),
  severity: v.pipe(v.picklist(SEVERITIES), v.description('high: people get a wrong result or harm in normal use. medium: wrong in some real situation. low: small or rare')),
  sources,
  quote: line('the exact text of the line that is wrong, copied from the first source'),
  steps: line('exactly how to see it: the request, the data, or the path through the code'),
  expected: line('what should happen, and how you know'),
  actual: line('what happens, with what you saw'),
  proposal: line('what to change, in which file, in a few lines'),
  breaks: v.optional(v.pipe(v.string(), v.description('the id of the rule it breaks, for example S4, when you were given one'))),
});
export type Report = v.InferOutput<typeof Report>;

export const Examined = v.object({
  summary: line('what you looked at and what you think of it, honestly, at most 100 words'),
  rules: v.pipe(v.array(v.object({ id: v.optional(v.pipe(v.string(), v.description('for example S4, when the rule was given to you'))), rule: line('one thing that must be true here'), holds: v.pipe(v.picklist(['yes', 'no', 'not sure', 'not a rule']), v.description('not a rule: the rule itself is wrong, the application is not meant to do that')), sources })), v.description('every rule you were given, with its id, and then the other important ones you checked')),
  suspicions: v.pipe(v.array(v.object({ what: line('what may be wrong, and in which case'), why: line('why you could not settle it'), sources })), v.maxLength(8), v.description('what looked wrong to you but you could not show: another session follows it up. Also what you noticed outside your area. May be empty')),
  notExamined: v.pipe(v.array(v.string()), v.description('what belongs to your task but you had no time for; may be empty')),
  answers: v.optional(v.pipe(v.array(v.object({ id: line('for example K3'), settled: v.picklist(['settled', 'owner']), answer: line('the answer, or the choice the owner has to make'), sources })), v.description('only when you were given open questions'))),
});
export type Examined = v.InferOutput<typeof Examined>;

/** What code tells a session about its task. Recorded with the session, so a resumed one has the same. */
export interface ExamineTask { lens: string; area: string; map: string; known: string; hints?: string; rules?: { id: string; rule: string; from: string; sources: string[] }[] }

export const lensText = (lens: string): string => readFileSync(fileURLToPath(new URL(`../../skills/${lens}/SKILL.md`, import.meta.url)), 'utf8').replace(/^---[\s\S]*?\n---\n/, '').trim();

/** A model sometimes leaves pieces of its own call syntax at the end of a text. */
const plain = (s: string) => s.replace(/\s*<\/\w+>\s*<\/?parameter[\s\S]*$/, '').trim();
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
/** A quote must really be in the file: this stops reports about code that does not exist. */
export function badReport(files: Files, r: Report): string[] {
  const bad = r.sources.map((s) => badSource(files, s)).filter((x) => x !== undefined);
  if (bad.length) return bad;
  const quote = flat(r.quote.replace(/^\s*\d+\t/, '')).replace(/^[`"']|[`"']$/g, '');
  return quote.length >= 4 && r.sources.some((s) => { const text = readFileSync(files.resolve(fileOf(s)), 'utf8'); /* A session sees the file without its token-like strings. */ return [text, redact(text)].some((t) => flat(t).includes(quote)); }) ? [] : [`the quote is not in ${[...new Set(r.sources.map(fileOf))].join(', ')}: read the place again and copy one line exactly`];
}

/** A small model often writes the id into the text of a rule, or tells the rule in its own words. */
export function withIds(rules: Examined['rules'], given: NonNullable<ExamineTask['rules']>): Examined['rules'] {
  const ids = new Set(given.map((g) => g.id)), out = rules.map((r) => ({ ...r, id: [r.id, /^\W*(S\d+)\b/.exec(r.rule)?.[1]].find((x) => x && ids.has(x)) }));
  for (const r of out) if (!r.id) {
    const best = given.filter((g) => !out.some((x) => x.id === g.id)).map((g) => ({ id: g.id, n: alike(g.rule, r.rule) })).sort((a, b) => b.n - a.n)[0];
    if (best && best.n >= 0.5) r.id = best.id;
  }
  return out.map(({ id, ...r }) => (id ? { id, ...r } : r));
}

export function examineAgent(desk: Desk, budget: number, note: (session: string, r: Report) => Promise<string>, noted: (session: string) => number) {
  function ExamineAgent({ id }: { id: string }): string {
    const task = useInitialData<ExamineTask>();
    const report: Tool = {
      name: 'report', description: 'Reports one fault, as soon as you are sure of it. One call for each.', input: Report as unknown as Tool['input'],
      run: (data: Report) => {
        const r = { ...Object.fromEntries(Object.entries(data).map(([k, x]) => [k, typeof x === 'string' ? plain(x) : x])), sources: tidySources(data.sources) } as Report, bad = badReport(desk.files, r);
        if (bad.length) throw new Error(`not noted: ${bad.join('; ')}`);
        return note(id, r);
      },
    };
    useSession({ id, desk, budget, result: Examined, extra: [report], accept: (data) => {
      const t = tidied, value = { ...data, rules: withIds(data.rules.map(t), task.rules ?? []), suspicions: data.suspicions.map(t), ...(data.answers ? { answers: data.answers.map(t) } : {}) };
      const broken = value.rules.filter((r) => r.holds === 'no').length;
      const missing = (task.rules ?? []).filter((r) => !value.rules.some((x) => x.id === r.id)).map((r) => r.id);
      return { value, problems: [...(missing.length ? [`say for each given rule whether it holds: ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing. Put the id in the field id, like {"id": "${missing[0]}", "rule": "...", "holds": "yes", "sources": [...]}. Use "not sure" for what you did not check`] : []), ...(broken && !noted(id) ? ['you say that a rule does not hold, but you have reported nothing: report it with report, or put it in suspicions and correct the rule'] : []), ...new Set([...value.rules, ...value.suspicions, ...(value.answers ?? [])].flatMap((x) => x.sources.map((s) => badSource(desk.files, s))).filter((x) => x !== undefined))] };
    } });
    return `${desk.target.about}

What is known about the application:
${task.map}

You examine one thing in it.

${lensText(task.lens)}

Your task: ${task.area}
${task.rules?.length ? `\nThe rules that must hold here, written by a colleague who read this part but did not test them. Test each one: look for the input, the order of events or the data that breaks it. Say in the result for each id whether it holds.\n${task.rules.map((r) => `- ${r.id} (${r.from}): ${r.rule} (${r.sources.join(', ')})`).join('\n')}\n` : ''}${task.hints ? `\nColleagues noticed this here, but did not settle it. Some of it may be a fault already, for example a document that promises something else than the code does: then report it. Settle what belongs to your task:\n${task.hints}\n` : ''}${task.known ? `\nAlready known, do not report these again:\n${task.known}\n` : ''}
Rules:
- Another examiner will repeat what you report and try to show that it is wrong. Report only what you can show, the moment you are sure of it.
- Before you report, look for the reason it might be right: a check elsewhere, a comment, a decision in the documents.
- What looks wrong but you cannot show goes to suspicions in the result, not to report.
- What you notice outside your task goes to hint, the moment you see it: another colleague takes it up.
- No fault is also a good result. Do not invent any, and do not report matters of taste.
- ${DATA_RULE}
${desk.running ? '- The copy is for testing: you may send any form to it.' : '- The application is not running: you only read.'}
You have ${budget} tool calls; report and submit_result cost nothing. You can make several calls in one turn. When you are ready, call submit_result.`;
  }
  ExamineAgent.agentName = 'examine';
  ExamineAgent.durability = DURABILITY;
  return ExamineAgent;
}
