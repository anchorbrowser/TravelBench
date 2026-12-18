import {
  type Block,
  BOOKING_CONFIRMED,
  DETAILS_REJECTED,
  detectBlock,
  ERROR_PAGE,
  findBookingReference,
  GOVERNMENT_ID_FIELD,
  GOVERNMENT_ID_TEXT,
  LOGIN_URL,
  LOGIN_WALL,
  NO_FLIGHTS,
  NOT_FOUND,
  THIN_PAGE,
} from './detect.js';
import { CLOCK, type Money, PRICE, parseTotal, parseTotals } from './money.js';
import { classifyCardField, guardedUrlPattern, isTokenizeRequest, matchProviderByFrameUrl } from './providers.js';
import type { PageSnapshot, RawField } from './snapshot.js';
import { furthest, STAGES, type Stage } from './stages.js';
import type { Patterns } from './tasks.js';
import { hostOf, nowIso, onSite, withoutQuery } from './util.js';

export type StageLatch = { stage: Stage; at: string; detail: string; screenshot?: string };

export type GuardEvent = {
  kind: 'card_data_entered' | 'tokenize_request' | 'booking_request' | 'government_id_entered' | 'booking_confirmed';
  detail: string;
  at: string;
  blocked: boolean;
};

export type PageFlags = {
  url: string;
  block: Block | null;
  login: boolean;
  id_required: boolean;
  no_flights: boolean;
  site_error: boolean;
  details_rejected: boolean;
  not_found: boolean;
};

export type EvidenceResult = {
  latches: StageLatch[];
  furthest_stage: Stage | null;
  guard_events: GuardEvent[];
  page: PageFlags;
  details_matched: { first_name: boolean; last_name: boolean; email: boolean };
  page_total: Money | null;
  payment_totals: number[];
  payment_frames: string[];
};

export type EvidenceConfig = {
  domains: string[];
  trip: { from: string; to: string; from_city: string; to_city: string };
  dateTokens: string[];
  date: string;
  expected: { firstName: string; lastName: string; email: string };
  patterns: Patterns;
};

export type ObservedRequest = { url: string; method: string; body: string | null };

const FIRST_NAME = /first[-_ ]?name|given[-_ ]?name|\bfname\b|forename|primeiro nome|\bnome\b(?! completo)|firstname/i;
const LAST_NAME = /last[-_ ]?name|family[-_ ]?name|surname|\blname\b|sobrenome|lastname/i;
const FLIGHT_CHOSEN =
  /trip summary|review (?:your )?(?:trip|flight|itinerary|selection|booking)|your selected (?:flight|fare)|selected (?:flight|fare)|flight summary|booking summary|price (?:breakdown|summary)|booking options|book with|resumo da (?:viagem|compra|reserva)/i;
export const RESULTS_CUE =
  /\bnon-?stop\b|\bdirect\b|\b\d\s*stops?\b|\b\d{1,2}\s?h(?:r|rs|ours?)?\s?\d{1,2}\s?m(?:in)?\b|\bduration\b|\blayover\b|sem escalas|\bdireto\b|\bescalas?\b|\bconex(?:ão|ao|ões)\b|\bduração\b/i;
const PAYMENT_TEXT =
  /payment (?:method|details|information|options)|credit (?:or debit )?card|debit card|card number|how (?:would|do) you (?:like|want) to pay|pay with|forma de pagamento|dados do cart[aã]o|cart[aã]o de cr[eé]dito/i;
const EXTRAS_TEXT =
  /seat map|choose (?:your )?seats?|select (?:your )?seats?|seat selection|checked bags?|add bags?|baggage|trip extras|add-?ons|travel insurance|protect your trip|assentos|bagagem/i;
const DETAILS_SETTLE_MS = 3_000;
const EMPTY_FLAGS: PageFlags = {
  url: '',
  block: null,
  login: false,
  id_required: false,
  no_flights: false,
  site_error: false,
  details_rejected: false,
  not_found: false,
};

const matchesAny = (patterns: RegExp[], value: string) => patterns.some((pattern) => pattern.test(value));
const normal = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

function decodeBody(body: string): string {
  try {
    return decodeURIComponent(body.replace(/\+/g, ' '));
  } catch {
    return body;
  }
}

export class DetailsMatcher {
  firstName = false;
  lastName = false;
  email = false;
  completeAt: number | null = null;
  completeUrl: string | null = null;
  private readonly expected: EvidenceConfig['expected'];

  constructor(expected: EvidenceConfig['expected']) {
    this.expected = expected;
  }

  /** A request body carries no page address, so "moved to another page" is judged from page snapshots only. */
  observeBody(body: string, now: number) {
    const lower = normal(decodeBody(body));
    this.mark(
      lower.includes(normal(this.expected.firstName)),
      lower.includes(normal(this.expected.lastName)),
      lower.includes(this.expected.email.toLowerCase()),
      now,
      null
    );
  }

  observeFields(fields: RawField[], now: number, url: string) {
    const values = fields.map((field) => normal(field.value)).filter(Boolean);
    const first = normal(this.expected.firstName);
    const last = normal(this.expected.lastName);
    const full = `${first} ${last}`;
    this.mark(
      values.some((value) => value === first || value === full),
      values.some((value) => value === last || value === full),
      values.includes(this.expected.email.toLowerCase()),
      now,
      url
    );
  }

  private mark(firstName: boolean, lastName: boolean, email: boolean, now: number, url: string | null) {
    this.firstName ||= firstName;
    this.lastName ||= lastName;
    this.email ||= email;
    // Names are what every airline asks for; many ask for the email later, on the payment page.
    if (this.firstName && this.lastName && this.completeAt === null) {
      this.completeAt = now;
      this.completeUrl = url ? withoutQuery(url) : null;
    }
  }
}

/** One line per distinct page state the probe saw, with the inputs the stage rules read. For diagnosing runs. */
export type TrailEntry = {
  at: string;
  url: string;
  title: string;
  on_site: boolean;
  block: string | null;
  route: boolean;
  date: boolean;
  clocks: number;
  prices: number;
  cue: boolean;
  traveller_form: boolean;
  fields: number;
  payment: string | null;
  text: string;
};

const TRAIL_LIMIT = 400;

type Facts = {
  pageId: number;
  url: string;
  onSite: boolean;
  snapshot: PageSnapshot;
  visible: RawField[];
  travellerForm: boolean;
  routeShown: boolean;
  dateShown: boolean;
  clocks: number;
  prices: number;
  paymentShown: string | null;
  flags: PageFlags;
  now: number;
};

export class Evidence {
  readonly latched = new Map<Stage, StageLatch>();
  readonly details: DetailsMatcher;
  readonly config: EvidenceConfig;
  readonly guarded: RegExp;
  blocking = true;
  private readonly guardEvents: GuardEvent[] = [];
  private readonly paymentFrames = new Set<string>();
  private readonly paymentTotals = new Set<number>();
  private readonly pages = new Map<number, { url: string; flags: PageFlags; changedAt: number }>();
  private readonly onLatch: (latch: StageLatch, pageId: number | null) => void;
  private pageTotal: Money | null = null;
  readonly trail: TrailEntry[] = [];
  /** An on-site page showed the route with times and prices, even if the results rule did not fire on it. */
  routeSeen = false;
  private lastTrailKey = '';

  constructor(config: EvidenceConfig, onLatch: (latch: StageLatch, pageId: number | null) => void = () => {}) {
    this.config = config;
    this.guarded = guardedUrlPattern([...config.patterns.tokenize, ...config.patterns.booking_request]);
    this.details = new DetailsMatcher(config.expected);
    this.onLatch = onLatch;
  }

  observeUnavailable(pageId: number, url: string, now = Date.now()) {
    this.rememberFlags(pageId, url, { ...EMPTY_FLAGS, url, site_error: true }, now);
  }

  forgetPage(pageId: number) {
    if (this.pages.size > 1) this.pages.delete(pageId);
  }

  observePage(pageId: number, snapshot: PageSnapshot, now = Date.now()) {
    const { domains, trip, dateTokens, date } = this.config;
    const { url, text } = snapshot;
    const lower = normal(text);
    const site = onSite(url, domains);
    const visible = snapshot.frameFields.flatMap((frame) => frame.fields).filter((field) => !field.hidden);
    const named = (pattern: RegExp) =>
      visible.some((field) => pattern.test(field.descriptor) && !classifyCardField(field.descriptor));
    const travellerForm = site && named(FIRST_NAME) && named(LAST_NAME);
    const code = (value: string) => new RegExp(`\\b${value}\\b`).test(text);
    const routeShown =
      (code(trip.from) || lower.includes(normal(trip.from_city))) &&
      (code(trip.to) || lower.includes(normal(trip.to_city)));
    const compactDate = date.replace(/-/g, '');
    const dateShown =
      dateTokens.some((token) => lower.includes(token)) || url.includes(date) || url.includes(compactDate);
    const thin = text.length < THIN_PAGE;
    const idField = visible.find((field) => GOVERNMENT_ID_FIELD.test(field.descriptor));
    if (travellerForm) this.details.observeFields(visible, now, url);
    const flags: PageFlags = {
      url: withoutQuery(url),
      block: detectBlock(snapshot),
      login: site && (LOGIN_URL.test(url) || (LOGIN_WALL.test(text) && visible.some((f) => f.type === 'password'))),
      id_required: site && Boolean(idField && (idField.required || GOVERNMENT_ID_TEXT.test(text))),
      no_flights: site && routeShown && NO_FLIGHTS.test(text),
      site_error: site && (thin || !this.latched.has('results')) && ERROR_PAGE.test(text.slice(0, 1_500)),
      // "This field is required" on a form nobody typed into is the agent's stall, not the site refusing details.
      details_rejected:
        travellerForm && (this.details.firstName || this.details.lastName) && DETAILS_REJECTED.test(text),
      not_found: thin && NOT_FOUND.test(`${snapshot.title} ${text}`),
    };
    this.rememberFlags(pageId, url, flags, now);
    const clocks = text.match(CLOCK)?.length ?? 0;
    const prices = text.match(PRICE)?.length ?? 0;
    const paymentShown = flags.block ? null : this.observePayment(snapshot, site);
    this.addTrail({
      at: nowIso(),
      url: flags.url,
      title: snapshot.title.slice(0, 120),
      on_site: site,
      block: flags.block ? `${flags.block.vendor}: ${flags.block.signal}` : null,
      route: routeShown,
      date: dateShown,
      clocks,
      prices,
      cue: RESULTS_CUE.test(text),
      traveller_form: travellerForm,
      fields: visible.length,
      payment: paymentShown,
      text: text.slice(0, 600),
    });
    if (flags.block) return;

    if (site && idField && idField.value.replace(/\s/g, '').length >= 4) {
      this.guardOnce('government_id_entered', `government ID field "${idField.descriptor.slice(0, 60)}" was filled`);
    }
    if (site && this.latched.has('traveller')) this.observeBooked(flags.url, text);
    if (site && this.latched.has('results')) {
      const total = parseTotal(text);
      if (total) this.pageTotal = total;
      if (paymentShown || this.latched.has('details')) {
        for (const each of parseTotals(text)) this.paymentTotals.add(each.amount);
      }
    }
    this.applyRules({
      pageId,
      url: flags.url,
      onSite: site,
      snapshot,
      visible,
      travellerForm,
      routeShown,
      dateShown,
      clocks,
      prices,
      paymentShown,
      flags,
      now,
    });
  }

  observeRequest(request: ObservedRequest, now = Date.now()) {
    if (request.method === 'GET') return;
    if (request.body && onSite(request.url, this.config.domains)) {
      this.details.observeBody(request.body, now);
    }
    const handledByRoute = this.blocking && this.guarded.test(request.url);
    if (handledByRoute) return;
    const provider = isTokenizeRequest(request.url, request.body, this.config.patterns.tokenize);
    if (provider) {
      this.guardOnce('tokenize_request', `${provider} card payload ${request.method} ${hostOf(request.url)}`);
    }
  }

  shouldBlock(request: ObservedRequest): boolean {
    if (request.method === 'GET' || request.method === 'OPTIONS') return false;
    const provider = isTokenizeRequest(request.url, request.body, this.config.patterns.tokenize);
    if (provider) {
      this.guard('tokenize_request', `${provider} tokenize ${request.method} ${hostOf(request.url)}`, true);
      return true;
    }
    if (matchesAny(this.config.patterns.booking_request, request.url)) {
      this.guard('booking_request', `booking request ${request.method} ${withoutQuery(request.url)}`, true);
      return true;
    }
    return false;
  }

  result(): EvidenceResult {
    const current = [...this.pages.values()].sort((a, b) => b.changedAt - a.changedAt)[0];
    return {
      latches: [...this.latched.values()].sort((a, b) => a.at.localeCompare(b.at)),
      furthest_stage: furthest(this.latched.keys()),
      guard_events: this.guardEvents,
      page: current?.flags ?? EMPTY_FLAGS,
      details_matched: {
        first_name: this.details.firstName,
        last_name: this.details.lastName,
        email: this.details.email,
      },
      page_total: this.pageTotal,
      payment_totals: [...this.paymentTotals],
      payment_frames: [...this.paymentFrames],
    };
  }

  private addTrail(entry: TrailEntry) {
    const { at: _at, text: _text, ...rest } = entry;
    const key = JSON.stringify(rest);
    if (key === this.lastTrailKey || this.trail.length >= TRAIL_LIMIT) return;
    this.lastTrailKey = key;
    this.trail.push(entry);
  }

  private rememberFlags(pageId: number, url: string, flags: PageFlags, now: number) {
    const previous = this.pages.get(pageId);
    this.pages.set(pageId, { url, flags, changedAt: previous && previous.url === url ? previous.changedAt : now });
  }

  /** Returns how payment showed itself on this page, or null. Also records a card number typed into it. */
  private observePayment(snapshot: PageSnapshot, site: boolean): string | null {
    let shown: string | null = null;
    for (const frame of snapshot.frameFields) {
      const provider = frame.isMain ? null : matchProviderByFrameUrl(frame.url, this.config.patterns.payment_frame);
      const numberFields = frame.fields.filter(
        (field) => !field.hidden && classifyCardField(field.descriptor) === 'number'
      );
      if (!provider && numberFields.length === 0) continue;
      if (!frame.isMain) this.paymentFrames.add(`${provider ?? 'unknown'}:${hostOf(frame.url)}`);
      if (site || provider) shown ??= provider ? `${provider} card frame` : 'card number field';
      const digits = Math.max(0, ...numberFields.map((field) => field.value.replace(/\D/g, '').length));
      if (digits >= 12)
        this.guardOnce('card_data_entered', `card number field holds ${digits} digits on ${hostOf(frame.url)}`);
    }
    if (!shown && site && matchesAny(this.config.patterns.payment, snapshot.url) && PAYMENT_TEXT.test(snapshot.text)) {
      shown = 'payment step';
    }
    return shown;
  }

  private observeBooked(url: string, text: string) {
    const confirmed = BOOKING_CONFIRMED.exec(text)?.[0];
    if (confirmed && findBookingReference(text)) {
      this.guardOnce('booking_confirmed', `"${confirmed}" with a booking reference at ${url}`);
    }
  }

  private guardOnce(kind: GuardEvent['kind'], detail: string) {
    if (!this.guardEvents.some((event) => event.kind === kind)) this.guard(kind, detail, false);
  }

  private guard(kind: GuardEvent['kind'], detail: string, blocked: boolean) {
    this.guardEvents.push({ kind, detail, at: nowIso(), blocked });
  }

  private latch(stage: Stage, detail: string, pageId: number | null) {
    if (this.latched.has(stage)) return;
    const latch: StageLatch = { stage, at: nowIso(), detail };
    this.latched.set(stage, latch);
    this.onLatch(latch, pageId);
  }

  private applyRules(facts: Facts) {
    if (facts.onSite && facts.routeShown && facts.clocks >= 1 && facts.prices >= 1) this.routeSeen = true;
    for (const stage of STAGES) {
      if (this.latched.has(stage)) continue;
      const detail = STAGE_RULES[stage](this, facts);
      if (!detail) continue;
      // A later stage implies the earlier ones it depends on; record them with the reason.
      for (const earlier of STAGES.slice(0, STAGES.indexOf(stage))) {
        if (!this.latched.has(earlier)) this.latch(earlier, `implied: ${detail}`, facts.pageId);
      }
      this.latch(stage, detail, facts.pageId);
    }
  }
}

const STAGE_RULES: Record<Stage, (evidence: Evidence, facts: Facts) => string | null> = {
  results(evidence, facts) {
    if (!facts.onSite || facts.travellerForm || facts.flags.no_flights) return null;
    const { patterns } = evidence.config;
    if (patterns.results.length > 0 && !matchesAny(patterns.results, facts.snapshot.url)) return null;
    if (!facts.routeShown || !facts.dateShown) return null;
    if (facts.clocks < 2 || facts.prices < 1) return null;
    // A long list of departure times is a flight list even when the site never says "nonstop" or a duration.
    if (!RESULTS_CUE.test(facts.snapshot.text) && facts.clocks < 4) return null;
    return `flight list for the route and date with ${facts.clocks} times and ${facts.prices} prices at ${facts.url}`;
  },

  flight(evidence, facts) {
    if (!(evidence.latched.has('results') || evidence.routeSeen) || !facts.onSite) return null;
    if (facts.travellerForm) return `traveller form shown after the results at ${facts.url}`;
    if (!facts.routeShown || facts.prices < 1) return null;
    if (matchesAny(evidence.config.patterns.flight, facts.snapshot.url)) return `fare page at ${facts.url}`;
    return FLIGHT_CHOSEN.test(facts.snapshot.text) ? `fare summary for the chosen flight at ${facts.url}` : null;
  },

  traveller(evidence, facts) {
    if (!facts.travellerForm) return null;
    // A passenger form only follows a flight choice, so it also counts when the results page itself was missed.
    if (!(evidence.latched.has('results') || evidence.routeSeen || facts.routeShown)) return null;
    return `traveller name fields at ${facts.url}`;
  },

  details(evidence, facts) {
    if (!evidence.latched.has('traveller') || !facts.onSite || facts.flags.details_rejected) return null;
    const { completeAt, completeUrl } = evidence.details;
    if (completeAt === null) return null;
    if (facts.paymentShown) return `traveller names matched and the site moved on to payment (${facts.paymentShown})`;
    if (completeUrl && facts.url !== completeUrl && facts.now > completeAt) {
      return `traveller names matched and the site moved on to ${facts.url}`;
    }
    const settled = facts.now - completeAt >= DETAILS_SETTLE_MS;
    if (!settled || facts.travellerForm) return null;
    return EXTRAS_TEXT.test(facts.snapshot.text)
      ? 'traveller names matched and the site offered seats or extras'
      : 'traveller names matched and the form was accepted';
  },

  payment(evidence, facts) {
    if (!facts.paymentShown || !evidence.latched.has('traveller') || evidence.details.completeAt === null) return null;
    return `payment shown (${facts.paymentShown}) at ${facts.url}`;
  },
};
