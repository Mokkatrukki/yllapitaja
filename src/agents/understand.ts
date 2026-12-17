// Understanding one part before anybody looks for faults in it: what it must achieve, how it works, and the rules that
// must hold. The rules are what the examiner tests afterwards.
import { useInitialData } from '@flue/runtime';
import * as v from 'valibot';
import { badSource, DATA_RULE, type Desk, DURABILITY, line, sources, tidySources, useSession } from './session.ts';

export const Understood = v.object({
  job: line('what this part must achieve, for whom, and what goes wrong for them when it fails; at most three sentences'),
  works: v.pipe(v.array(v.object({ step: line('one step: what comes in, what is done to it, what goes out and to where'), sources })), v.minLength(2), v.maxLength(12), v.description('how it works, in the order it happens')),
  data: v.pipe(v.array(v.object({ what: line('a piece of state: a table, a file, a field, a session value, a cache, a cookie'), life: line('who writes it, who reads it, when it is emptied or goes out of date'), sources })), v.maxLength(10), v.description('may be empty')),
  rules: v.pipe(v.array(v.object({
    rule: line('one thing that must always be true, so exact that it can be tested: name the values, the order, the limit'),
    from: v.pipe(v.picklist(['document', 'test', 'code', 'inferred']), v.description('document: a document or a comment says it. test: a test requires it. code: the code plainly intends it. inferred: your own conclusion from the job')),
    sources,
  })), v.minLength(3), v.maxLength(15), v.description('the rules, the most important first')),
  careful: v.pipe(v.array(v.object({ what: line('what a person who changes this part must know, and what breaks otherwise'), sources })), v.maxLength(8), v.description('may be empty')),
  questions: v.pipe(v.array(v.object({ question: line('what you could not settle, or where a document and the code say different things'), settles: line('what would settle it'), sources })), v.maxLength(6), v.description('may be empty')),
});
export type Understood = v.InferOutput<typeof Understood>;
export interface UnderstandTask { area: string; map: string }

const tidy = (u: Understood): Understood => {
  const t = <T extends { sources: string[] }>(x: T): T => ({ ...x, sources: tidySources(x.sources) });
  return { ...u, works: u.works.map(t), data: u.data.map(t), rules: u.rules.map(t), careful: u.careful.map(t), questions: u.questions.map(t) };
};

export function understandAgent(desk: Desk, budget: number) {
  function UnderstandAgent({ id }: { id: string }): string {
    const task = useInitialData<UnderstandTask>();
    useSession({ id, desk, budget, result: Understood, accept: (data, used) => {
      const value = tidy(data), problems = [...new Set([...value.works, ...value.data, ...value.rules, ...value.careful, ...value.questions].flatMap((x) => x.sources.map((s) => badSource(desk.files, s))).filter((x) => x !== undefined))];
      if (!used.includes('read_file')) problems.push('you have not read any file yet: read the files of the part first');
      return { problems, value };
    } });
    return `${desk.target.about}

What is known about the application:
${task.map}

You explain one part of it, so that a colleague can change it safely and another can test it. You do not look for faults; when you happen to see one, keep it with hint and go on.

The part: ${task.area}

How to work:
1. Read the files of the part whole. Then look at who calls it and what it calls.
2. Read what the documents${desk.target.documents.length ? ` (${desk.target.documents.join(', ')})` : ''}, the comments and the tests say about it: search for its names.
3. ${desk.running ? 'See with request what the part gives in the running copy.' : 'The application is not running: you only read.'}
4. Call submit_result.

About the rules, the most important thing you write:
- A rule says what must be true for the users, not what a line does. Bad: "sort() is called on the dates". Good: "The orders of a customer are in order of their date, also when two were made on the same day".
- Think of the whole job: what is shown and left out, limits, order and ties, empty and missing data, old data, who may do what, what is kept and for how long, what the user sees when something fails.
- Write the rule as it is meant to be, also when you doubt that the code keeps it. Another colleague tests that.
- ${DATA_RULE}
You have ${budget} tool calls. You can make several in one turn.`;
  }
  UnderstandAgent.agentName = 'understand';
  UnderstandAgent.durability = DURABILITY;
  return UnderstandAgent;
}
