// The overview: what the application is for, its parts, every action and the main loop. Its answer is data, and code
// checks that every source it names exists.
import { statSync } from 'node:fs';
import * as v from 'valibot';
import type { Files } from '../safety.ts';
import { badSource, DATA_RULE, type Desk, DURABILITY, line, sources, tidySources, useSession } from './session.ts';

export const Overview = v.object({
  purpose: line('what the application is for, in two sentences'),
  users: line('who uses it, when and why'),
  parts: v.pipe(v.array(v.object({ name: line('short name'), does: line('what this part is responsible for, one or two sentences'), files: v.pipe(v.array(v.string()), v.minLength(1), v.description('its main files')), sources })), v.minLength(2), v.description('the parts of the application, usually 3 to 10')),
  actions: v.pipe(v.array(v.object({ where: line('page or address'), action: line('what the user or a program can do there'), changes: line('what it changes, or: nothing, it only shows'), sources })), v.minLength(1), v.description('every page and every action')),
  loop: v.pipe(v.array(line('one step')), v.minLength(1), v.description('the main loop as steps: the way a person uses it again and again')),
  stops: v.pipe(v.array(v.object({ what: line('where the loop stops or gets hard, and why'), sources })), v.description('may be empty')),
  questions: v.pipe(v.array(v.object({ question: line('what you could not settle'), settles: line('what would settle it: a document, a measurement, the owner'), sources })), v.description('open questions; may be empty. Better a question here than a guess above')),
});
export type Overview = v.InferOutput<typeof Overview>;

export function tidy(o: Overview): Overview {
  const t = <T extends { sources: string[] }>(x: T): T => ({ ...x, sources: tidySources(x.sources) });
  return { ...o, parts: o.parts.map(t), actions: o.actions.map(t), stops: o.stops.map(t), questions: o.questions.map(t) };
}
export function badSources(files: Files, o: Overview): string[] {
  const file = (f: string) => { try { statSync(files.resolve(f)); return undefined; } catch { return `there is no file ${f}`; } };
  return [...new Set([...[...o.parts, ...o.actions, ...o.stops, ...o.questions].flatMap((x) => x.sources.map((s) => badSource(files, s))), ...o.parts.flatMap((p) => p.files.map(file))].filter((x) => x !== undefined))];
}

/** What a session gives back. `unchecked`: sources that were still wrong when the session had no tries left. */
export interface OverviewResult { overview: Overview; unchecked: string[] }

export function overviewAgent(desk: Desk, budget: number) {
  function OverviewAgent({ id }: { id: string }): string {
    useSession({ id, desk, budget, result: Overview, accept: (data) => { const overview = tidy(data), unchecked = badSources(desk.files, overview); return { problems: unchecked, value: { overview, unchecked } satisfies OverviewResult }; } });
    return `${desk.target.about}

You find out what this application is for and how it is meant to be used, so that colleagues who never saw the code can use it as its owner would, and later examine it.

How to work:
1. List the files. Read the documents${desk.target.documents.length ? ` (${desk.target.documents.join(', ')})` : ''}.
2. Read the code that answers requests, then the code of each part.${desk.running ? '\n3. Open the main pages of the running copy with request and compare them with what you read.' : '\n3. The application is not running in this session: you only read.'}
4. Call submit_result.

Rules:
- Write only what you have seen in a file${desk.running ? ' or in the running copy' : ''}. Give the file and the line.
- Documents can be out of date. When a document and the code differ, the code is right: add it to the questions.
- What you cannot settle is a question, not a fact.
- ${DATA_RULE}
- Do not look for faults.
You have ${budget} tool calls. You can make several in one turn. Keep one or two for the end.`;
  }
  OverviewAgent.agentName = 'overview';
  OverviewAgent.durability = DURABILITY;
  return OverviewAgent;
}
