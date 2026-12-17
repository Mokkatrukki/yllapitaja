// What a run writes about itself: loki.txt for people, events.jsonl for programs.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { observe } from '@flue/runtime';
import { redact } from './safety.ts';

export type Log = (line: string) => void;
export const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[cut, ${s.length - n} characters more]` : s);

export function openLog(dir: string): Log {
  return (line) => {
    const l = redact(`${new Date().toLocaleTimeString('fi-FI')} ${line}`);
    console.log(l);
    appendFileSync(join(dir, 'loki.txt'), `${l}\n`);
  };
}

/** Turns, tokens and tool calls of each session (by instance id), counted from the events of this process. */
export interface Use { turns: number; input: number; output: number; cached: number; cost: number; tools: number; failed: number; /** Tokens in the conversation at its last turn. */ context: number }

/** Writes the events to events.jsonl, without the pieces of text that arrive one by one. */
export function watch(dir: string, log: Log): Map<string, Use> {
  const uses = new Map<string, Use>(), at = join(dir, 'events.jsonl');
  observe((e, ctx) => {
    const use = uses.get(ctx.id) ?? { turns: 0, input: 0, output: 0, cached: 0, cost: 0, tools: 0, failed: 0, context: 0 };
    uses.set(ctx.id, use);
    let row: Record<string, unknown> | undefined;
    if (e.type === 'turn') {
      const u = e.response.usage;
      use.turns++; if (e.purpose === 'agent') use.context = u?.totalTokens ?? use.context; use.input += u?.input ?? 0; use.output += u?.output ?? 0; use.cached += u?.cacheRead ?? 0; use.cost += u?.cost.total ?? 0;
      row = { ms: e.durationMs, purpose: e.purpose, finish: e.response.finishReason, usage: u, error: e.response.error?.message };
      if (e.isError) log(`${ctx.id}: the model failed: ${e.response.error?.message ?? 'no reason given'}`);
    } else if (e.type === 'tool_start') row = { tool: e.toolName, call: e.toolCallId, args: e.args };
    else if (e.type === 'tool') {
      use.tools++; if (e.isError) use.failed++;
      const result = typeof e.effectiveResult === 'string' ? e.effectiveResult : JSON.stringify(e.effectiveResult ?? e.result ?? '');
      row = { tool: e.toolName, call: e.toolCallId, ms: e.durationMs, isError: e.isError, result: cut(result, 2000) };
    } else if (e.type === 'submission_settled') row = { outcome: e.outcome, error: e.error };
    else if (e.type === 'submission_recovery') { row = { operation: e.operation, outcome: e.outcome, error: e.error }; log(`${ctx.id}: recovery: ${e.operation} ${e.outcome}`); }
    else if (e.type === 'submission_running' || e.type === 'compaction' || e.type === 'log') row = { ...e } as Record<string, unknown>;
    if (row) appendFileSync(at, `${redact(JSON.stringify({ at: new Date().toISOString(), session: ctx.id, type: e.type, ...row }))}\n`);
  });
  return uses;
}
