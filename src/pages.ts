// What code can see on the pages by itself, without a model: accessibility faults (axe-core), errors of the browser's
// console, requests that fail, pages wider than the screen, and which role opens which page.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import type { Copy } from './copy.ts';
import { type Files, stayHome } from './safety.ts';

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
export const PHONE = { width: 375, height: 812 };

export interface Place { role: string; page: string; /** What was done just before, when it was more than opening the page. */ after?: string; html?: string; detail?: string }
/** One kind of fault, with every place it was seen in. `key` is the same from run to run. */
export interface Trouble { key: string; kind: 'accessibility' | 'bug'; severity: 'high' | 'medium' | 'low'; title: string; expected: string; proposal: string; places: Place[] }

/** An address without what changes from one thing to another. */
export const pattern = (path: string): string => path.split(/[?#]/)[0]!.replace(/\/\d+(?=\/|$)/g, '/:n').replace(/\/[0-9a-f-]{16,}(?=\/|$)/gi, '/:id');

/** Collects the troubles of all pages of a run. */
export class Troubles {
  readonly all = new Map<string, Trouble>();
  add(t: Omit<Trouble, 'places'>, p: Place): void {
    const own = this.all.get(t.key) ?? { ...t, places: [] }; this.all.set(t.key, own);
    if (own.places.length < 40 && !own.places.some((x) => pattern(x.page) === pattern(p.page) && x.role === p.role && x.html === p.html)) own.places.push(p);
  }
  load(list: Trouble[]): void { for (const t of list) for (const p of t.places) this.add(t, p); }
}

interface Violation { id: string; impact: string | null; help: string; helpUrl: string; nodes: { html: string; failureSummary?: string }[] }

/** A page of a browser that is watched: what goes wrong is kept with the last thing that was done. */
export class Watched {
  after: string | undefined;
  private fresh: string[] = [];
  private readonly page: Page; private readonly role: string; private readonly origin: string; private readonly troubles: Troubles;
  constructor(page: Page, role: string, origin: string, troubles: Troubles) {
    this.page = page; this.role = role; this.origin = origin; this.troubles = troubles;
    page.on('pageerror', (e) => this.note('script', e.message, 'A script of the page ends in an error'));
    page.on('console', (m) => {
      // A request that was stopped at the border of the copy, or that failed, has its own message below.
      if (m.type() === 'error' && !/Failed to load resource|ERR_BLOCKED_BY_CLIENT|blockedbyclient/i.test(m.text())) this.note('console', m.text(), 'The browser writes an error to the console');
    });
    page.on('response', (r) => { if (r.url().startsWith(origin) && r.status() >= 400 && !(r.request().isNavigationRequest() && r.status() < 500) && !/\/favicon\.ico$/.test(r.url())) this.note('request', `${r.status()} ${r.request().method()} ${pattern(r.url().slice(origin.length))}`, 'A request of the page fails'); });
    page.on('requestfailed', (r) => {
      const why = r.failure()?.errorText ?? '';
      // What the page itself cancels, and what is stopped at the border of the copy, is no fault.
      if (r.url().startsWith(origin) && !/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|NS_BINDING_ABORTED/i.test(why) && !/\/favicon\.ico$/.test(r.url())) this.note('request', `no answer to ${r.method()} ${pattern(r.url().slice(origin.length))} (${why})`, 'A request of the page fails');
    });
  }
  private place(): Place { return { role: this.role, page: this.page.url().replace(this.origin, '') || '/', ...(this.after ? { after: this.after } : {}) }; }
  private note(what: string, message: string, title: string): void {
    const short = message.replaceAll(this.origin, '').replace(/\s+/g, ' ').slice(0, 300), stable = short.replace(/nonce-[\w+/=-]+|sha\d+-[\w+/=]+|\d+/g, '#').slice(0, 120);
    this.fresh.push(short);
    this.troubles.add({ key: `${what}:${stable}`, kind: 'bug', severity: what === 'script' || /^5/.test(short) ? 'medium' : 'low', title: `${title}: ${short.slice(0, 160)}`, expected: 'the page works without errors in the browser', proposal: 'find what causes the message and correct it there' }, { ...this.place(), detail: short });
  }
  /** Errors since the last time this was asked. */
  errors(): string[] { return this.fresh.splice(0); }
  /** Examines the page as it is now. Gives the number of kinds of accessibility faults. */
  async inspect(): Promise<number | undefined> {
    const r = await this.page.evaluate(`(async () => { if (!window.axe) { ${AXE} } const r = await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'], resultTypes: ['violations'] }); return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, nodes: v.nodes.slice(0, 8).map((n) => ({ html: n.html.slice(0, 300), failureSummary: n.failureSummary })) })); })()`).catch(() => undefined) as Violation[] | undefined;
    for (const v of r ?? []) for (const n of v.nodes) this.troubles.add({ key: `axe:${v.id}`, kind: 'accessibility', severity: v.impact === 'critical' || v.impact === 'serious' ? 'medium' : 'low', title: `${v.help} (axe: ${v.id})`, expected: `WCAG: ${v.help.toLowerCase()}. ${v.helpUrl.split('?')[0]}`, proposal: 'correct it in the template or the style that makes these elements' }, { ...this.place(), html: n.html, detail: n.failureSummary?.replace(/\s+/g, ' ').slice(0, 300) ?? '' });
    // axe is content with a placeholder as the name of a field, but it is gone as soon as something is written.
    const bare = await this.page.evaluate(() => [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]),textarea,select')].filter((e) => e.checkVisibility() && !(e as HTMLInputElement).labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.getAttribute('title') && e.getAttribute('placeholder')).slice(0, 8).map((e) => e.outerHTML.slice(0, 300))).catch(() => [] as string[]);
    for (const html of bare) this.troubles.add({ key: 'bare-field', kind: 'accessibility', severity: 'medium', title: 'A field has only its placeholder as a name: its label is not tied to it', expected: 'a label with for and id, or around the field, so that a screen reader says what to write', proposal: 'tie the label that is seen beside the field to it' }, { ...this.place(), html });
    const wide = await this.page.evaluate(() => document.documentElement.scrollWidth - innerWidth).catch(() => 0);
    if (wide > 1) this.troubles.add({ key: `wide:${pattern(this.place().page)}`, kind: 'bug', severity: 'low', title: `The page ${pattern(this.place().page)} is wider than a phone's screen`, expected: `the page fits ${PHONE.width} px`, proposal: 'find the element that is too wide' }, { ...this.place(), detail: `${wide} px too wide` });
    return r?.length;
  }
}

/** A browser window of one role, as it is logged in to the copy. */
export async function windowOf(browser: Browser, copy: Copy, role: string): Promise<BrowserContext> {
  const c = await browser.newContext({ viewport: PHONE, acceptDownloads: false }); await stayHome(c, copy.origin); c.setDefaultTimeout(10_000);
  const all = copy.jars.get(role)?.toJSON() ?? []; if (all.length) await c.addCookies(all.map(([name, value]) => ({ name, value, url: copy.origin })));
  return c;
}

/** Links that change something or lead to a file although they look like pages. */
const LEAVE = /log-?out|sign-?out|ulos|delete|remove|poista|unlock|reset|export|download|\.(csv|pdf|xlsx?|zip|ics|json|xml|png|jpe?g|webp|svg)(\?|$)/i;
export interface Visit { page: string; status: number; roles: string[]; /** axe did not run here: nothing can be told as gone from it. */ unexamined?: true }
/** The kinds of pages that were gone through whole. */
export const wholePages = (visits: Visit[]): Set<string> => {
  const not = new Set(visits.filter((v) => v.unexamined).map((v) => pattern(v.page)));
  return new Set(visits.map((v) => pattern(v.page)).filter((p) => !not.has(p)));
};

/** Goes through the pages that links lead to, as each role. A role starts only from its own pages: what it finds tells what it is meant to see. A few of each kind are enough. */
export async function crawl(browser: Browser, copy: Copy, starts: (role: string) => string[], troubles: Troubles, limit = 40): Promise<Map<string, Visit>> {
  const seen = new Map<string, Visit>();
  for (const role of copy.roles) {
    const c = await windowOf(browser, copy, role), queue = [...new Set(['/', ...starts(role)])], asked = new Set(queue), kinds = new Map<string, number>();
    try {
      const page = await c.newPage(), watch = new Watched(page, role, copy.origin, troubles); page.on('dialog', (d) => void d.dismiss().catch(() => undefined));
      for (let n = 0; queue.length && n < limit; n++) {
        const at = queue.shift()!, r = await page.goto(copy.origin + at, { waitUntil: 'load' }).catch(() => undefined);
        if (!r) continue;
        // A page made in the browser is ready only when its own requests have ended.
        await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(250); const whole = (await watch.inspect()) !== undefined;
        // A redirect shows another page than the one that was asked for: that one is what was seen.
        const here = page.url().replace(copy.origin, '').split('#')[0] || '/', v = seen.get(here) ?? { page: here, status: r.status(), roles: [] }; seen.set(here, v); if (!v.roles.includes(role)) v.roles.push(role); if (!whole) v.unexamined = true;
        if (!page.url().startsWith(copy.origin)) continue;
        const links = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => (a as HTMLAnchorElement).href)).catch(() => [] as string[]);
        for (const l of links) {
          if (!l.startsWith(`${copy.origin}/`)) continue;
          const p = l.slice(copy.origin.length).split('#')[0]!; if (asked.has(p) || LEAVE.test(p)) continue;
          const path = p.split('?')[0]!, parts = path.split('/').filter(Boolean), kind = p.includes('?') ? `${path}?` : parts.length > 1 ? `${parts.slice(0, -1).map((x) => (/^\d+$/.test(x) ? ':n' : x)).join('/')}/*` : path;
          const many = (kinds.get(kind) ?? 0) + 1; kinds.set(kind, many); if (many > (kind.endsWith('/*') ? 6 : 2)) continue;
          asked.add(p); queue.push(p);
        }
      }
    } finally { await c.close(); }
  }
  return seen;
}

export interface Access { page: string; found: string[]; opens: Record<string, boolean> }
/** Every role asks for every page that any role found. A page is open when it answers 200 itself. */
export async function access(copy: Copy, visits: Map<string, Visit>): Promise<Access[]> {
  const out: Access[] = [], roles = copy.roles;
  if (roles.length < 2) return out;
  // An application made in the browser gives the same shell for every address: that says nothing about who may see the page.
  const none = await copy.ask('GET', '/tutkija-no-such-page', undefined, 30_000).catch(() => undefined), shell = none?.status === 200 ? none.body : undefined;
  for (const v of [...visits.values()].filter((x) => x.status < 400)) {
    const opens: Record<string, boolean> = {}; let empty = false;
    for (const role of roles) { const r = await copy.ask('GET', v.page, undefined, 30_000, role).catch(() => undefined); opens[role] = r?.status === 200; if (r?.status === 200 && r.body === shell) empty = true; }
    if (!empty) out.push({ page: v.page, found: v.roles, opens });
  }
  return out;
}
/** Pages that a role can open although no link leads it there: somebody has to look whether that is meant. */
export const unlinked = (list: Access[]): { role: string; found: string[]; pages: string[] }[] => {
  const by = new Map<string, { role: string; found: string[]; pages: string[] }>();
  for (const a of list) for (const [role, ok] of Object.entries(a.opens)) if (ok && !a.found.includes(role)) {
    const k = `${role}|${a.found.join()}`, e = by.get(k) ?? { role, found: a.found, pages: [] }; by.set(k, e); e.pages.push(a.page);
  }
  return [...by.values()];
};

const MARKUP = /\.(hbs|ejs|html?|tsx|jsx|vue|svelte|njk|pug|php|erb|astro|ts|js|mjs|cjs)$/;
/** The line of the code that most likely makes this element: the one with the most of its names. */
export function lineOf(files: Files, html: string): string | undefined {
  const tag = /^<[^>]*>/.exec(html)?.[0] ?? '', names = [...tag.matchAll(/\b(id|name|class|for|href|src|placeholder|aria-label)="([^"]{3,})"/g)].flatMap((m) => (m[1] === 'class' ? [m[2]!, ...m[2]!.split(/\s+/).filter((x) => x.length > 5)] : [m[2]!]));
  const words = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(); if (words.length >= 5) names.push(words.slice(0, 40));
  let best: { at: string; n: number } | undefined;
  if (names.length) for (const f of files.list()) {
    if (!MARKUP.test(f) || /\.min\.|(^|\/)(tests?|__tests__|e2e)\/|\.(test|spec)\./.test(f)) continue;
    const body = readFileSync(join(files.root, f), 'utf8'); if (!names.some((x) => body.includes(x))) continue;
    body.split('\n').forEach((l, i) => { const n = names.filter((x) => l.includes(x)).reduce((s, x) => s + Math.min(x.length, 20), 0); if (n > (best?.n ?? 5)) best = { at: `${f}:${i + 1}`, n }; });
  }
  return best?.at;
}
