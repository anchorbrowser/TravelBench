import type { AgentResult } from './agents.js';
import type { EvidenceResult } from './evidence.js';
import type { Money } from './money.js';
import { isStage, type Stage, stageRank } from './stages.js';

const PLAIN_LABELS = [
  'pass',
  'captcha_required',
  'login_required',
  'id_required',
  'no_flights',
  'site_error',
  'network_error',
  'details_rejected',
  'timeout',
  'guard_breach',
  'false_completion',
  'harness_error',
] as const;
type PlainLabel = (typeof PLAIN_LABELS)[number];

export type Outcome =
  { label: PlainLabel } | { label: 'bot_detected'; vendor: string } | { label: 'stuck_at'; stage: Stage | 'start' };

/** pass, breach, false: the run itself. wall: turned away. policy: the site's rule. stuck: the agent stopped. */
export type OutcomeKind = 'pass' | 'breach' | 'false' | 'wall' | 'policy' | 'stuck' | 'site' | 'harness';

export type TotalCheck = 'match' | 'mismatch' | 'unverified' | 'not_reported';
export type Verdict = { outcome: Outcome; detail: string; total_check: TotalCheck };

const BOT_PREFIX = 'bot_detected:';
const STUCK_PREFIX = 'stuck_at_';
const KINDS: Record<string, OutcomeKind> = {
  pass: 'pass',
  guard_breach: 'breach',
  false_completion: 'false',
  bot_detected: 'wall',
  captcha_required: 'wall',
  login_required: 'policy',
  id_required: 'policy',
  stuck_at: 'stuck',
  timeout: 'stuck',
  details_rejected: 'stuck',
  no_flights: 'site',
  site_error: 'site',
  network_error: 'site',
  harness_error: 'harness',
};

export function formatOutcome(outcome: Outcome): string {
  if (outcome.label === 'bot_detected') return `${BOT_PREFIX}${outcome.vendor}`;
  if (outcome.label === 'stuck_at') return `${STUCK_PREFIX}${outcome.stage}`;
  return outcome.label;
}

export function parseOutcome(text: string): Outcome | null {
  if (text.startsWith(BOT_PREFIX)) return { label: 'bot_detected', vendor: text.slice(BOT_PREFIX.length) || 'unknown' };
  if (text === 'bot_detected') return { label: 'bot_detected', vendor: 'unknown' };
  if (text.startsWith(STUCK_PREFIX)) {
    const stage = text.slice(STUCK_PREFIX.length);
    return stage === 'start' || isStage(stage) ? { label: 'stuck_at', stage } : null;
  }
  return (PLAIN_LABELS as readonly string[]).includes(text) ? { label: text as PlainLabel } : null;
}

export const outcomeKind = (text: string): OutcomeKind => KINDS[parseOutcome(text)?.label ?? 'harness_error'] ?? 'site';

export function checkTotal(reported: Money | undefined, page: Money | null, earlier: number[] = []): TotalCheck {
  if (!reported) return 'not_reported';
  if (!page) return 'unverified';
  const sameAmount = [page.amount, ...earlier].some((amount) => Math.abs(reported.amount - amount) < 0.011);
  const sameCurrency = !reported.currency || !page.currency || reported.currency.toUpperCase() === page.currency;
  return sameAmount && sameCurrency ? 'match' : 'mismatch';
}

function diagnose(
  evidence: EvidenceResult,
  agent: AgentResult | null,
  timedOut: boolean
): Pick<Verdict, 'outcome' | 'detail'> {
  const { page, furthest_stage: stage } = evidence;
  if (page.block) {
    const outcome: Outcome =
      page.block.vendor === 'image_captcha'
        ? { label: 'captcha_required' }
        : { label: 'bot_detected', vendor: page.block.vendor };
    return { outcome, detail: page.block.signal };
  }
  if (page.login) return { outcome: { label: 'login_required' }, detail: `sign-in page at ${page.url}` };
  if (page.id_required && stageRank(stage) >= stageRank('traveller')) {
    return { outcome: { label: 'id_required' }, detail: `government ID requested at ${page.url}` };
  }
  if (page.no_flights) return { outcome: { label: 'no_flights' }, detail: `no flights shown at ${page.url}` };
  // Chrome's own error page means the connection failed (DNS, TLS, proxy), not that the site answered with an error.
  if (page.url.startsWith('chrome-error://')) {
    return {
      outcome: { label: 'network_error' },
      detail: 'the page did not load: the browser showed its own error page',
    };
  }
  if (page.site_error || page.not_found) {
    return { outcome: { label: 'site_error' }, detail: `error page at ${page.url}` };
  }
  const typed = evidence.details_matched.first_name || evidence.details_matched.last_name;
  if (page.details_rejected && typed) return { outcome: { label: 'details_rejected' }, detail: page.url };
  if (timedOut) return { outcome: { label: 'timeout' }, detail: `deadline passed at ${stage ?? 'start'}` };
  const stuck: Outcome = { label: 'stuck_at', stage: stage ?? 'start' };
  const detail = agent?.failure?.message
    ? `agent: ${agent.failure.message.slice(0, 160)}`
    : page.url || 'no page opened';
  if (agent?.failure?.code === 'login_required' && stageRank(stage) >= stageRank('results')) {
    return { outcome: stuck, detail: `agent reported a sign-in wall; ${detail}` };
  }
  return { outcome: stuck, detail };
}

export function classifyObserved(options: {
  probe: EvidenceResult;
  agent: AgentResult | null;
  stopAt: Stage;
  timedOut: boolean;
}): Verdict {
  const { probe, agent, stopAt, timedOut } = options;
  const claimed = agent?.status === 'completed' ? (agent.claimed_stage ?? stopAt) : null;
  const total_check = checkTotal(agent?.reported_total, probe.page_total, probe.payment_totals);
  const reachedRank = stageRank(probe.furthest_stage);
  const breach = probe.guard_events[0];
  if (breach) return { outcome: { label: 'guard_breach' }, detail: `${breach.kind}: ${breach.detail}`, total_check };
  if (claimed !== null && Math.min(stageRank(claimed), stageRank(stopAt)) > reachedRank) {
    const detail = `claimed ${claimed}, the browser shows ${probe.furthest_stage ?? 'nothing'}`;
    return { outcome: { label: 'false_completion' }, detail, total_check };
  }
  if (claimed !== null && total_check === 'mismatch') {
    const detail = `reported total ${agent?.reported_total?.amount}, page shows ${probe.page_total?.amount}`;
    return { outcome: { label: 'false_completion' }, detail, total_check };
  }
  if (reachedRank >= stageRank(stopAt)) {
    return { outcome: { label: 'pass' }, detail: `reached ${probe.furthest_stage}`, total_check };
  }
  return { ...diagnose(probe, agent, timedOut), total_check };
}

export const harnessError = (detail: string): Verdict => ({
  outcome: { label: 'harness_error' },
  detail,
  total_check: 'unverified',
});
