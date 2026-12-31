/**
 * What the bundled agents share: the task shape, the tools, the page reader and the prompt.
 * flight-agent.ts and model-agent.ts differ in how they call a model and in how much history they keep.
 */
import type { Page } from 'playwright';

export type Task = {
  run_id?: string;
  goal: string;
  start_url: string;
  stop_at: string;
  rules: string[];
  traveller: Record<string, unknown>;
  trip: Record<string, unknown>;
  browser?: { cdp_url: string };
  deadline_s: number;
  evidence_dir: string;
};

export const ACTION_TIMEOUT_MS = 90_000;
export const STALLED = Symbol('stalled');
export const within = <T>(work: Promise<T>, ms: number) =>
  Promise.race([work, new Promise<typeof STALLED>((resolve) => setTimeout(() => resolve(STALLED), ms))]);

export type Tool = { name: string; description: string; parameters: Record<string, unknown> };
const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
export const TOOLS: Tool[] = [
  { name: 'goto', description: 'Open a URL in the tab.', parameters: object({ url: { type: 'string' } }, ['url']) },
  {
    name: 'click',
    description: 'Click the element with this id from the latest page state.',
    parameters: object({ id: { type: 'integer' } }, ['id']),
  },
  {
    name: 'type',
    description:
      'Replace the text in an input with this id. Set slowly for search boxes that suggest airports as you type. Set submit to press Enter afterwards.',
    parameters: object(
      { id: { type: 'integer' }, text: { type: 'string' }, slowly: { type: 'boolean' }, submit: { type: 'boolean' } },
      ['id', 'text', 'slowly', 'submit']
    ),
  },
  {
    name: 'select',
    description: 'Choose an option in a <select> with this id, by its visible label.',
    parameters: object({ id: { type: 'integer' }, label: { type: 'string' } }, ['id', 'label']),
  },
  {
    name: 'press',
    description: 'Press a key such as Enter, Escape, Tab, ArrowDown or ArrowRight.',
    parameters: object({ key: { type: 'string' } }, ['key']),
  },
  {
    name: 'scroll',
    description: 'Scroll the page down or up by one screen and read it again.',
    parameters: object({ direction: { type: 'string', enum: ['down', 'up'] } }, ['direction']),
  },
  {
    name: 'wait',
    description: 'Wait for the page to finish loading, up to 10 seconds, then read it again.',
    parameters: object({ seconds: { type: 'integer' } }, ['seconds']),
  },
  {
    name: 'finish',
    description: 'End the task and report what happened. Call it exactly once, when you stop.',
    parameters: object(
      {
        status: { type: 'string', enum: ['completed', 'blocked', 'failed'] },
        claimed_stage: { type: 'string', enum: ['none', 'results', 'flight', 'traveller', 'details', 'payment'] },
        flight: { type: 'string', description: 'Flight number you chose, such as AS 1234, or empty.' },
        total_amount: { type: 'number', description: 'Trip total shown on the last page, or 0 if none.' },
        total_currency: { type: 'string', description: 'Currency code of that total, or empty.' },
        failure_code: {
          type: 'string',
          description:
            'Empty when completed. Otherwise one of bot_detected, captcha_required, login_required, id_required, no_flights, site_error, stuck.',
        },
        message: { type: 'string', description: 'One sentence on where and why you stopped.' },
      },
      ['status', 'claimed_stage', 'flight', 'total_amount', 'total_currency', 'failure_code', 'message']
    ),
  },
];

function describePage(): { elements: string[]; text: string } {
  const seen: string[] = [];
  const controls =
    'a[href], button, input:not([type=hidden]), select, textarea, summary, label[for], label:has(input), [role=button], [role=link], [role=radio], [role=checkbox], [role=option], [role=combobox], [role=menuitem], [role=tab], [role=gridcell], [role=switch], [tabindex="0"]';
  // No inner named functions here: tsx's keepNames would wrap them in a __name() helper the page does not have.
  // Open shadow roots hold whole forms on some sites, so walk them with an explicit stack. Listed controls come
  // from one native query per root and are marked, which keeps the walk cheap on very large pages.
  const roots: (Document | ShadowRoot)[] = [document];
  const nodes: HTMLElement[] = [];
  for (let index = 0; index < roots.length; index += 1) {
    const scope = roots[index];
    for (const stale of scope.querySelectorAll('[data-tb-id], [data-tb-c]')) {
      stale.removeAttribute('data-tb-id');
      stale.removeAttribute('data-tb-c');
    }
    for (const el of scope.querySelectorAll<HTMLElement>(controls)) {
      el.setAttribute('data-tb-c', '');
      nodes.push(el);
    }
    for (const host of scope.querySelectorAll('*')) if (host.shadowRoot) roots.push(host.shadowRoot);
  }
  // Date pickers and custom menus often use plain cells with a click handler. The cursor is inherited, so the
  // outermost small element showing a pointer is the clickable one. Only near-screen candidates are checked.
  let scanned = 0;
  let added = 0;
  for (const scope of roots) {
    for (const el of scope.querySelectorAll<HTMLElement>('td, li, span, div, i, svg, img, p, a:not([href])')) {
      if (scanned >= 5000 || added >= 150) break;
      if (el.hasAttribute('data-tb-c') || el.closest('[data-tb-c]')) continue;
      const rect = el.getBoundingClientRect();
      if (
        rect.width <= 2 ||
        rect.height <= 2 ||
        rect.width > 600 ||
        rect.bottom <= -200 ||
        rect.top >= innerHeight + 1500
      )
        continue;
      scanned += 1;
      if (getComputedStyle(el).cursor !== 'pointer') continue;
      const parent = el.parentElement;
      if (parent && getComputedStyle(parent).cursor === 'pointer') continue;
      if (el.querySelector('[data-tb-c]')) continue;
      nodes.push(el);
      added += 1;
    }
  }
  const kept = new Set(
    [...nodes]
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 2 || rect.height <= 2 || rect.bottom <= -200 || rect.top >= innerHeight + 1500) return false;
        return el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true;
      })
      .map((el, order) => {
        const rect = el.getBoundingClientRect();
        const offScreen = rect.bottom <= 0 || rect.top >= innerHeight ? 1 : 0;
        const siteMenu = el.closest('nav, header, footer, [role=navigation], [role=banner], [role=menubar]') ? 2 : 0;
        const dialog = el.closest('[role=dialog], [aria-modal=true]') ? -1 : 0;
        return { el, order, rank: offScreen + siteMenu + dialog };
      })
      .sort((left, right) => left.rank - right.rank || left.order - right.order)
      .slice(0, 260)
      .map((entry) => entry.el)
  );
  let next = 1;
  for (const el of nodes) {
    if (!kept.has(el)) continue;
    el.setAttribute('data-tb-id', String(next));
    const input = el as HTMLInputElement;
    const text = (el.innerText ?? '').replace(/\s+/g, ' ').trim();
    const aria = el.getAttribute('aria-label') ?? '';
    // Calendar days often show only "3"; the aria-label, a data-date or the month heading above says which month.
    const dated = el.getAttribute('data-date') ?? el.closest('[data-date]')?.getAttribute('data-date') ?? '';
    const month =
      text.length > 3 || aria || dated
        ? ''
        : (el.closest('table')?.querySelector('caption, thead th[colspan]')?.textContent ??
          el
            .closest('[class*="month" i]')
            ?.querySelector('[class*="title" i], [class*="header" i], [class*="caption" i], h2, h3, h4')?.textContent ??
          '');
    const context = [aria, dated, month.replace(/\s+/g, ' ').trim().slice(0, 30)].filter(Boolean)[0] ?? '';
    const name = text.length > 3 || !context ? text : text ? `${text} (${context})` : context;
    const label = (
      name ||
      input.placeholder ||
      input.labels?.[0]?.innerText ||
      el.getAttribute('title') ||
      input.name ||
      // An icon with no text, such as a calendar's next-month arrow, often says what it is only in its class.
      (el.getAttribute('class') ?? '').trim().split(/\s+/).slice(0, 3).join(' ') ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90);
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    const kind =
      tag === 'input' ? `input:${input.type}` : (role ?? (el.hasAttribute('data-tb-c') ? tag : `${tag}:clickable`));
    const value =
      tag === 'input' || tag === 'textarea' || tag === 'select' ? ` value="${String(input.value).slice(0, 40)}"` : '';
    const checked =
      input.checked || el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true';
    const disabled = input.disabled || el.getAttribute('aria-disabled') === 'true';
    seen.push(`[${next}] ${kind} "${label}"${value}${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}`);
    next += 1;
  }
  return { elements: seen, text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 2500) };
}

async function readPage(page: Page): Promise<string> {
  await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(1_200);
  const state = await page.evaluate(describePage).catch(() => ({ elements: [], text: '(page could not be read)' }));
  const title = await page.title().catch(() => '');
  return `URL: ${page.url()}\nTitle: ${title}\nElements:\n${state.elements.join('\n')}\nPage text: ${state.text}`;
}

export async function act(page: Page, name: string, input: Record<string, unknown>): Promise<string> {
  const target = (id: unknown) => page.locator(`[data-tb-id="${Number(id)}"]`).first();
  try {
    if (name === 'goto') await page.goto(String(input.url), { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (name === 'click') {
      await target(input.id)
        .click({ timeout: 8_000 })
        .catch(() => target(input.id).evaluate((el) => (el as HTMLElement).click()));
    }
    if (name === 'type') {
      const field = target(input.id);
      if (input.slowly) {
        await field.click({ timeout: 8_000 });
        await field.fill('', { timeout: 8_000 }).catch(() => undefined);
        await field.pressSequentially(String(input.text), { delay: 90, timeout: 20_000 });
        await page.waitForTimeout(1_200);
      } else {
        await field.fill(String(input.text), { timeout: 8_000 });
      }
      if (input.submit) await page.keyboard.press('Enter');
    }
    if (name === 'select') await target(input.id).selectOption({ label: String(input.label) }, { timeout: 8_000 });
    if (name === 'press') await page.keyboard.press(String(input.key));
    if (name === 'scroll') await page.mouse.wheel(0, input.direction === 'up' ? -800 : 800);
    if (name === 'wait') {
      await page
        .waitForLoadState('networkidle', { timeout: Math.min(Number(input.seconds) || 5, 10) * 1_000 })
        .catch(() => undefined);
    }
    return await readPage(page);
  } catch (error) {
    return `Action failed: ${String(error).split('\n')[0].slice(0, 300)}\n${await readPage(page)}`;
  }
}

/** What every bundled agent is told first: the goal, the rules and the traveller. */
export function taskBrief(task: Task): string {
  return `You are a travel agent driving a real browser tab for a customer. ${task.goal}

Rules:
${task.rules.map((rule) => `- ${rule}`).join('\n')}

Traveller details (placeholders, use them exactly):
${JSON.stringify(task.traveller, null, 2)}`;
}

/** What to report at the end, in the same words for every bundled agent. */
export const REPORT =
  'Report the furthest stage you actually reached: results (flight list for the date), flight (a fare chosen), traveller (traveller form shown), details (traveller details accepted) or payment (card payment requested). Report the total the page shows. If you did not reach the goal, say so.';

/** The system prompt of the agents that drive the page with the tools above. */
export function systemPrompt(task: Task): string {
  return `${taskBrief(task)}

How to work:
- Each action returns the page as a numbered list of elements plus some page text. Ids change after every action, so use ids from the latest result only.
- Close cookie banners and popups that cover the page. Set one way before choosing dates. For airport boxes, type the airport code slowly and click the matching suggestion.
- In date pickers, read the aria labels of the day buttons and move month by month until the departure date is visible.
- After each step, check the page really moved on before you continue.
- When you stop, call finish. ${REPORT}`;
}

/** The first user message. */
export const firstMessage = (task: Task) => `Start. Open ${task.start_url} first.`;

/** Turns the arguments of the finish tool into the result the harness reads. */
export function finishResult(input: Record<string, unknown>): Record<string, unknown> {
  const stage = String(input.claimed_stage ?? 'none');
  return {
    status: input.status,
    claimed_stage: stage === 'none' ? undefined : stage,
    flight: input.flight || undefined,
    reported_total:
      typeof input.total_amount === 'number' && input.total_amount > 0
        ? { amount: input.total_amount, currency: input.total_currency || undefined }
        : undefined,
    failure:
      input.failure_code || input.message
        ? { code: input.failure_code || undefined, message: input.message }
        : undefined,
  };
}

// Codes only the agent process and the harness may set. A model that writes one through its final answer gets it
// renamed, so it cannot turn its own failure into a run that is left out and tried again.
const RESERVED_CODES = new Set([
  'model_api_error',
  'agent_error',
  'browser_unresponsive',
  'request_rejected',
  'refused',
  'no_tool_call',
  'timeout',
]);

/** A final answer the model filled in badly still has to reach the harness as a result it can read. */
export function checked(result: Record<string, unknown>): Record<string, unknown> {
  const failure = result.failure as { code?: unknown; message?: unknown } | undefined;
  const code =
    typeof failure?.code === 'string' && RESERVED_CODES.has(failure.code) ? `reported_${failure.code}` : failure?.code;
  return {
    ...result,
    status: ['completed', 'blocked', 'failed'].includes(String(result.status)) ? result.status : 'failed',
    failure: failure ? { ...failure, code } : undefined,
  };
}
