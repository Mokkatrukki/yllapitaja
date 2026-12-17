// The checker: a fresh session that tries to show that a finding is wrong.
import { useInitialData } from '@flue/runtime';
import * as v from 'valibot';
import { SEVERITIES } from './examine.ts';
import { badSource, DATA_RULE, type Desk, DURABILITY, line, sources, tidySources, useSession } from './session.ts';

export const Verdict = v.object({
  verdict: v.pipe(v.picklist(['confirmed', 'refuted', 'intended', 'unclear']), v.description('confirmed: the problem is real. refuted: it is not true. intended: true, but the documents or a comment say it is meant to be so. unclear: you could not settle it')),
  evidence: v.pipe(v.picklist(['observed', 'proven', 'inferred']), v.description('observed: you made it happen in the running copy. proven: you followed the code or compared the texts to a certain wrong result. inferred: it only looks so')),
  severity: v.pipe(v.picklist(SEVERITIES), v.description('your own view. high: wrong result or harm in normal use. medium: wrong in some real situation. low: small or rare')),
  proof: line('what you did and saw that decides it'),
  sources,
  proposalProblem: v.optional(v.pipe(v.string(), v.description('only when the proposed change would break something, or undo what a comment, a test or a document decided: what it breaks, and a better change'))),
  duplicateOf: v.optional(v.pipe(v.string(), v.description('the id of another finding in your list that has the same cause: one change cures both'))),
});
export type Verdict = v.InferOutput<typeof Verdict>;
export interface CheckTask { finding: Record<string, unknown>; others: { id: string; title: string }[] }

/** Rules of evidence that code keeps: what was not shown is not confirmed. */
export function weigh(d: Verdict, used: string[]): Verdict & { verdict: Verdict['verdict'] | 'plausible' } {
  const evidence = d.evidence === 'observed' && !used.some((t) => ['request', 'measure', 'sql'].includes(t)) ? 'proven' : d.evidence;
  return { ...d, evidence, verdict: (d.verdict === 'confirmed' && evidence === 'inferred' ? 'plausible' : d.verdict) as Verdict['verdict'] };
}

export function checkAgent(desk: Desk, budget: number) {
  function CheckAgent({ id }: { id: string }): string {
    const task = useInitialData<CheckTask>();
    useSession({ id, desk, budget, result: Verdict, accept: (data, used) => {
      const value = weigh({ ...data, sources: tidySources(data.sources) }, used), problems = value.sources.map((s) => badSource(desk.files, s)).filter((x) => x !== undefined);
      if (value.duplicateOf && !task.others.some((o) => o.id === value.duplicateOf)) { if (/^[A-Z]?\d|^#/.test(value.duplicateOf)) problems.push(`there is no finding ${value.duplicateOf} in your list: leave duplicateOf out`); delete value.duplicateOf; }
      if (!used.length) problems.push('you have not looked at anything yet: read the code yourself first');
      return { problems, value };
    } });
    return `${desk.target.about}

${desk.target.documents.length ? `The documents: ${desk.target.documents.join(', ')}.\n\n` : ''}Another examiner reported this problem:

${JSON.stringify(task.finding, null, 1)}

Examiners are often wrong: they misread code, miss a check that is made somewhere else, or take something for a fault that is meant to be so. Find out whether it is true. Try to show that it is wrong:
1. Read the place yourself, and the code around it: who calls it, with what values, what is checked before.
2. ${desk.running ? 'When it is about behaviour, do the steps in the running copy with request or sql.' : 'The application is not running: you only read. That alone is no reason to refute.'}
3. Search the documents and comments for a decision that makes it intended.
4. When the problem is real, try the proposed change in your mind on other input and against the comments and tests around it. A true problem often comes with a wrong cure: then say so in proposalProblem. It does not change the verdict.
If it stands after that, it is confirmed. If the problem is real but the report gets a detail wrong, it is confirmed: say the right detail in the proof. Judge the severity yourself: examiners make things sound worse than they are.
${task.others.length ? `\nOther findings in the same files. If one change would cure both, they are the same problem, also when one is about the code and the other about a document or a version: give its id in duplicateOf, and still judge whether this one is true:\n${task.others.map((o) => `- ${o.id}: ${o.title}`).join('\n')}\n` : ''}
Do not look for other problems; one that you happen to see goes to hint. ${DATA_RULE}
You have ${budget} tool calls. Then call submit_result.`;
  }
  CheckAgent.agentName = 'check';
  CheckAgent.durability = DURABILITY;
  return CheckAgent;
}
