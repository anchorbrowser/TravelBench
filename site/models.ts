/**
 * The "Models" section of the results page: the browser held still, the model changed. It is drawn from
 * published/models/board.json, the file `live board` writes, and it is left out when that file is missing.
 */

type SessionConfig = { path: string; hardware: string | null };
type Helpers = {
  esc: (value: unknown) => string;
  logo: (site: string, size?: number) => string;
  /** The display name of a site, such as "American Airlines" for aa.com. */
  name: (site: string) => string;
  /** What this repository holds for an Anchor setup's session settings, or null when it has no such file. */
  sessionConfig: (setup: string) => SessionConfig | null;
  /** The paths of a vendor's mark, drawn in a box of 24 by 24, or null when this repository has no mark for it. */
  vendorIcon: (vendor: string) => string | null;
  repoUrl: string;
};
type Row = {
  label: string;
  vendor: string;
  browser: string;
  score: number;
  ci95: [number, number] | null;
  runScores: number[];
  passed: number;
  graded: number;
  /** Runs that are not graded: harness errors and runs that are missing. */
  open: number;
  cost: number | null;
  seconds: number | null;
  started: string | null;
  ended: string | null;
  perTask: Record<string, { graded: number; passed: number }>;
  /** Sites with no graded run. A row with any is not ranked. */
  ungraded: number;
  ranked: boolean;
  /** Models on the same score share a rank. */
  rank: number | null;
};
type ModelBoard = { runs: number; tasks: string[]; rateDate: string | null; rows: Row[] };
type Marks = { defs: string; id: (row: Row) => string; mark: (row: Row, size: number) => string };
type Mode = 'cost' | 'time';
type Axis = {
  of: (row: Row) => number;
  log: boolean;
  tick: (value: number) => string;
  title: string;
  unit: (row: Row) => string;
};
/** One way to draw the plot, with the models on its frontier from the lowest cost or time up. */
type View = { mode: Mode; front: Row[] };
type Size = {
  width: number;
  height: number;
  pad: { left: number; right: number; top: number; bottom: number };
  kind: string;
  maxChars: number;
};
/** A line is thin: the lines that lead to names and the pieces of the frontier line. */
type Box = { left: number; right: number; top: number; bottom: number; thin?: boolean };
type Spot = Box & { lead: Box | null; far: number };
type Point = { row: Row; name: string; x: number; y: number; front: boolean; width: number };

const X_TICKS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];
const round1 = (value: number) => (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, '');
/** A gap between two scores, such as 3.3 points. A gap too small to print as a number is still said to be one. */
const points = (gap: number) =>
  gap > 0 && round1(gap) === '0' ? 'under 0.1 points' : `${round1(gap)} ${round1(gap) === '1' ? 'point' : 'points'}`;
const money = (value: number) => `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;
const tickMoney = (value: number) => `$${value < 0.01 ? value.toFixed(3) : value < 1 ? value.toFixed(2) : value}`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** A date as the page prints it, such as 29 December 2026. */
export const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const list = (names: string[]) =>
  names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const inWords = (count: number) => WORDS[count] ?? String(count);
const capital = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

const SITE_NAME = /^[a-z0-9][a-z0-9.-]*$/i;
const BROWSERS: Record<string, string> = {
  local: 'the same local Chromium',
  cdp: 'the same browser, reached over CDP',
};

const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;

/**
 * The board is a file, and what it holds lands in the page's HTML, in style attributes and in image paths. So
 * numbers must be numbers and a site name must look like one, and a file in another shape stops the build instead
 * of changing the page. Rows without a score are dropped. The rest are listed by score, and by cost where the
 * score is the same, whatever order the file has them in. Rows whose score does not cover every site go last and
 * get no rank. Models on the same score share one.
 */
function readBoard(board: unknown): ModelBoard {
  const wrong = (what: string) => new Error(`The model board is not in the shape the board command writes: ${what}.`);
  // The board holds counts, shares, dollars and seconds. None of them is below 0, and a share is at most 100.
  const number = (value: unknown, what: string, most = Infinity): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw wrong(`${what} is not a number`);
    if (value < 0 || value > most) {
      throw wrong(`${what} is ${value}, which is ${value < 0 ? 'below 0' : `above ${most}`}`);
    }
    return value;
  };
  const maybe = (value: unknown, what: string) => (value === null || value === undefined ? null : number(value, what));
  const date = (value: unknown, what: string): string | null => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw wrong(`${what} is not a date`);
    return value;
  };
  const entries = field(board, 'rows');
  const tasks = field(board, 'tasks');
  if (!Array.isArray(entries) || !Array.isArray(tasks)) throw wrong('it needs a list of rows and a list of tasks');
  const runs = number(field(board, 'runs'), 'runs');
  if (!Number.isInteger(runs) || runs < 1) throw wrong('runs is not a whole number of 1 or more');
  const sites = tasks.map((site: unknown) => {
    if (typeof site !== 'string' || !SITE_NAME.test(site)) throw wrong(`${JSON.stringify(site)} is not a site name`);
    return site;
  });
  if (new Set(sites).size < sites.length) throw wrong('a site is listed twice');
  const scored = (entry: unknown) => field(entry, 'score') !== null && field(entry, 'score') !== undefined;
  const rows = entries
    .filter(scored)
    .map((entry: unknown): Row => {
      const label = String(field(entry, 'label') ?? field(entry, 'agent') ?? '');
      const of = (what: string) => `${what} of ${JSON.stringify(label)}`;
      const perTask = Object.fromEntries(
        sites.map((site) => {
          const cell = field(field(entry, 'per_task'), site);
          if (!cell) return [site, { graded: 0, passed: 0 }];
          const graded = number(field(cell, 'graded'), of(`graded runs at ${site}`));
          return [site, { graded, passed: number(field(cell, 'passed'), of(`passed runs at ${site}`), graded) }];
        })
      );
      const ungraded = sites.filter((site) => perTask[site].graded === 0).length;
      const ci95 = field(entry, 'ci95');
      // The upper end of the interval is a share, and the lower end is no more than the upper one.
      const upper = Array.isArray(ci95) ? number(ci95[1], of('interval'), 100) : null;
      const runScores = field(entry, 'per_run_scores');
      const vendor = field(entry, 'vendor');
      return {
        label,
        vendor: vendor ? String(vendor) : '',
        browser: String(field(entry, 'browser') ?? ''),
        score: number(field(entry, 'score'), of('score'), 100),
        ci95: Array.isArray(ci95) && upper !== null ? [number(ci95[0], of('interval'), upper), upper] : null,
        runScores: (Array.isArray(runScores) ? runScores : [])
          .filter((score: unknown) => score !== null)
          .map((score: unknown) => number(score, of('run scores'), 100)),
        passed: number(field(entry, 'passed'), of('passed runs')),
        graded: number(field(entry, 'graded'), of('graded runs')),
        open:
          number(field(entry, 'excluded_harness_errors') ?? 0, of('harness errors')) +
          number(field(entry, 'missing') ?? 0, of('missing runs')),
        cost: maybe(field(entry, 'cost_per_task_usd'), of('cost')),
        seconds: maybe(field(field(entry, 'duration_s'), 'mean'), of('duration')),
        started: date(field(entry, 'first_run_at'), of('first run')),
        ended: date(field(entry, 'last_run_at'), of('last run')),
        perTask,
        ungraded,
        ranked: ungraded === 0,
        rank: null,
      };
    })
    .sort(
      (a, b) => Number(b.ranked) - Number(a.ranked) || b.score - a.score || (a.cost ?? Infinity) - (b.cost ?? Infinity)
    );
  for (const row of rows) {
    if (row.ranked) row.rank = 1 + rows.filter((other) => other.ranked && other.score > row.score).length;
  }
  const rateCard = field(board, 'rate_card');
  const rateDate = rateCard ? date(`${String(field(rateCard, 'date'))}T00:00:00Z`, 'the rate card date') : null;
  return { runs, tasks: sites, rateDate, rows };
}

/** The section says every row ran in one browser, so a board that mixes setups is refused. */
function browserOf(rows: Row[], sessionConfig: Helpers['sessionConfig']): { name: string; path: string | null } {
  const setup = rows[0].browser;
  if (rows.some((row) => row.browser !== setup) || setup.includes('+')) {
    throw new Error(
      `The model board compares models in one browser setup, and its rows ran in more than one: ${rows.map((row) => `${row.label} in ${row.browser}`).join('; ')}.`
    );
  }
  if (!setup.startsWith('anchor')) {
    return { name: Object.hasOwn(BROWSERS, setup) ? BROWSERS[setup] : 'the same browser', path: null };
  }
  const file = sessionConfig(setup);
  return {
    name: file?.hardware === 'mac' ? 'the same Anchor session on Mac hardware' : 'the same Anchor browser session',
    path: file?.path ?? null,
  };
}

/**
 * One drawing per vendor, defined once and used wherever a model is named. A vendor this repository has no
 * mark for gets the first letter of its name on a filled square.
 */
function vendorMarks(rows: Row[], { esc, vendorIcon }: Helpers): Marks {
  const ids = new Map<string, string>();
  const symbols: string[] = [];
  // A model the board gives no vendor stands for itself.
  const key = (row: Row) => row.vendor || row.label;
  for (const row of rows) {
    if (ids.has(key(row))) continue;
    ids.set(key(row), `v${ids.size + 1}`);
    const letter = `<rect x="2" y="2" width="20" height="20" rx="6"/><text x="12" y="16.4" text-anchor="middle" style="font:700 12px var(--sans);fill:var(--paper)">${esc(([...key(row).trim()][0] ?? '').toUpperCase())}</text>`;
    const drawing = (row.vendor && vendorIcon(row.vendor)) || letter;
    symbols.push(`<symbol id="${ids.get(key(row))}" viewBox="0 0 24 24">${drawing}</symbol>`);
  }
  const id = (row: Row) => ids.get(key(row)) ?? '';
  return {
    defs: `<svg class="v-defs" width="0" height="0" aria-hidden="true">${symbols.join('')}</svg>`,
    id,
    mark: (row, size) =>
      `<svg class="v-mark" width="${size}" height="${size}" aria-hidden="true"><use href="#${id(row)}"/></svg>`,
  };
}

// A row without a cost or a time has 0 there. It is left out of the plot, and the table has no number for it.
const AXES: Record<Mode, Axis> = {
  cost: {
    of: (row) => row.cost ?? 0,
    log: true,
    tick: tickMoney,
    title: 'Cost per site in model tokens, log scale',
    unit: (row) => `${money(row.cost ?? 0)} per site`,
  },
  time: {
    of: (row) => row.seconds ?? 0,
    log: false,
    tick: (value) => `${value} s`,
    title: 'Time per site',
    unit: (row) => `${Math.round(row.seconds ?? 0)} s per site`,
  },
};
const MODES: Mode[] = ['cost', 'time'];

/** The models no other model beats on both counts: as high a score for less, or a higher score for as little. */
function frontier(rows: Row[], of: Axis['of']): Row[] {
  const ranked = rows.filter((row) => row.ranked && of(row) > 0);
  const beats = (other: Row, row: Row) =>
    other.score >= row.score && of(other) <= of(row) && (other.score > row.score || of(other) < of(row));
  return ranked.filter((row) => !ranked.some((other) => beats(other, row)));
}

/**
 * What stands out, above the table: the top score, the lowest cost and the fastest. Models on the same score
 * share the top, so none of them is named for it.
 */
function picks(rows: Row[], marks: Marks, esc: Helpers['esc']): string {
  const ranked = rows.filter((row) => row.ranked);
  if (ranked.length < 2) return '';
  const least = (among: Row[], of: Axis['of']) => among.reduce((lowest, row) => (of(row) < of(lowest) ? row : lowest));
  const named = (row: Row) => `${marks.mark(row, 22)}<span>${esc(row.label)}</span>`;
  // The rows come sorted by score.
  const best = ranked[0].score;
  const tops = ranked.filter((row) => row.score === best);
  const next = ranked.find((row) => row.score < best);
  const lead = next ? `, ${points(best - next.score)} above the next model` : '';
  const behind = (row: Row) =>
    row.score < best ? `${points(best - row.score)} below the top score` : 'at the top score';
  const who = tops.length === 1 ? named(tops[0]) : `<span>${capital(inWords(tops.length))} models tied</span>`;
  const found = [
    ['Top score', who, `${round1(best)}% of sites${tops.length === 1 ? '' : ' each'}${lead}`, `${round1(best)}%`],
  ];
  // A model is picked out for its cost or its time only when the models differ in it as the page prints it. Of
  // the models that print the same, the one higher in the table is named.
  const { cost, time } = AXES;
  const price = (row: Row) => money(cost.of(row));
  const priced = ranked.filter((row) => cost.of(row) > 0);
  const cheap = priced.length > 1 ? least(priced, (row) => Number(price(row).slice(1))) : null;
  if (cheap && priced.some((row) => price(row) !== price(cheap))) {
    found.push(['Lowest cost', named(cheap), `${cost.unit(cheap)}, ${behind(cheap)}`, price(cheap)]);
  }
  const whole = (row: Row) => Math.round(time.of(row));
  const timed = ranked.filter((row) => time.of(row) > 0);
  const fast = timed.length > 1 ? least(timed, whole) : null;
  if (fast && timed.some((row) => whole(row) !== whole(fast))) {
    found.push(['Fastest', named(fast), `${time.unit(fast)}, ${behind(fast)}`, `${whole(fast)} s`]);
  }
  if (found.length < 2) return '';
  // A wide screen shows the sentence, a narrow one the number alone.
  const cards = found.map(
    ([kind, name, fact, short]) =>
      `<div class="m-pick"><span class="m-pick-k">${kind}</span><strong>${name}</strong><span class="m-pick-f">${fact}</span><b class="m-pick-v" aria-hidden="true">${short}</b></div>`
  );
  return `<div class="m-picks">${cards.join('')}</div>`;
}

const DOT = 4.5;
// The line that joins a dot to its name, when the name stands right above or below it.
const STEM = 8;
const TAG_H = 18;
// What a name's label holds beside the name: the vendor's mark, and the room around the two.
const TAG_PAD = 24;

// The width of each character in the page's sans at weight 500 and 12px, to the half pixel, as a browser measured
// them. A browser sets a whole name a little narrower than their sum, because it moves some pairs of letters closer.
const WIDTHS: [number, string][] = [
  [2.5, ' '],
  [3, "',.:;Iijl|"],
  [3.5, '!'],
  [4.5, '1frt'],
  [5, '"()*[]{}'],
  [5.5, '/J\\_'],
  [6, '-sz'],
  [6.5, '27+<=>^ackvy~'],
  [7, '358?FLeoux'],
  [7.5, '469$BESZbdghnpq'],
  [8, '0PRT'],
  [8.5, '#KUXY\u2026'],
  [9, '&ACDGHNV'],
  [9.5, '%OQw'],
  [10.5, '@'],
  [11, 'Mm'],
  [13, 'W'],
];
const GLYPHS = new Map(WIDTHS.flatMap(([width, chars]) => [...chars].map((char): [string, number] => [char, width])));
/** The width of a name in the plot. A character that was not measured counts as a wide one. */
const textWidth = (text: string) => Math.ceil([...text].reduce((sum, char) => sum + (GLYPHS.get(char) ?? 9.5), 0));

/** A name as short as the plot needs it: a bracketed ending goes first, then the end of the name. */
function shortName(label: string, max: number): string {
  const name = [...label].length <= max ? label : label.replace(/\s*\([^)]*\)\s*$/, '');
  const chars = [...name];
  return chars.length <= max
    ? name
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}\u2026`;
}

const apart = (a: Box, b: Box, gap: number) =>
  a.right + gap <= b.left || b.right + gap <= a.left || a.bottom + gap <= b.top || b.bottom + gap <= a.top;

/**
 * The places a name can take by its dot: above or below it, centred on the dot or with more of the name to one
 * side, and right beside the dot. Each place counts how far it is from the dot. A name above or below its dot is
 * joined to it by a line, so a name that stands over several dots still shows which one it names.
 */
function spotsFor(point: Point, frame: Box, belowFirst: boolean): Spot[] {
  const spots: Spot[] = [];
  const add = (left: number, top: number, lead: Box | null, far: number) => {
    const spot = { left, right: left + point.width, top, bottom: top + TAG_H, lead, far };
    const inside =
      spot.left >= frame.left + 2 &&
      spot.right <= frame.right - 2 &&
      spot.top >= frame.top + 2 &&
      spot.bottom <= frame.bottom - 2;
    if (inside) spots.push(spot);
  };
  const shares = [
    [0.5, 0],
    [0.25, 1],
    [0.75, 1],
    [0.1, 2],
    [0.9, 2],
  ];
  for (let level = 0; level < 4; level++) {
    for (const side of belowFirst ? [1, -1] : [-1, 1]) {
      for (const [share, aside] of shares) {
        const away = DOT + STEM + level * (TAG_H + 6);
        const left = Math.min(Math.max(point.x - point.width * share, frame.left + 2), frame.right - 2 - point.width);
        const top = side < 0 ? point.y - away - TAG_H : point.y + away;
        // The line keeps clear of other dots from a little way off its own dot, so dots on one score can stand close.
        const lead = {
          left: point.x - 1,
          right: point.x + 1,
          top: side < 0 ? top + TAG_H : point.y + DOT + 3,
          bottom: side < 0 ? point.y - DOT - 3 : top,
          thin: true,
        };
        // Pushed in from the edge of the plot, a name may no longer stand over its dot.
        if (left + 8 <= point.x && point.x <= left + point.width - 8) add(left, top, lead, level * 10 + aside);
      }
    }
  }
  // Beside the dot, for dots that stand one above the other.
  for (const left of [point.x + DOT + 5, point.x - DOT - 5 - point.width]) add(left, point.y - TAG_H / 2, null, 4);
  return spots;
}

// What a model without its name counts for, more than any set of places does.
const UNNAMED = 3000;
// What a name over the frontier line counts for: more than a name one level farther from its dot.
const ON_LINE = 15;

/**
 * Where each model's name sits. Scores sit close together and costs lie far apart, so the dots form a band, and
 * a name has to stay clear of the other dots, the other names and the lines that lead to them. It keeps off the
 * frontier line too, as long as it has another place. Along the band the names go above and below by turns.
 * Taking the nearest free place for one name can leave none for the next, so the places are searched for the set
 * that names the most models and keeps the names nearest their dots. A model on the frontier counts three times.
 * A name with no free place is left out: the table names every model. The search ends after a fixed number of
 * steps, so on a board crowded enough to use them all, a name it had not placed by then is left out as well.
 */
function placeTags(points: Point[], frame: Box, lines: Box[]): (Spot | null)[] {
  const dots = points.map((point) => ({
    left: point.x - DOT,
    right: point.x + DOT,
    top: point.y - DOT,
    bottom: point.y + DOT,
  }));
  const leftToRight = points.map((_, index) => index).sort((a, b) => points[a].x - points[b].x);
  // A name keeps 4 units from a dot and from another name. A line that leads to a name keeps 3 from everything.
  const clear = (spot: Spot, other: Box) =>
    apart(spot, other, other.thin ? 3 : 4) && (!spot.lead || apart(spot.lead, other, 3));
  // A place over another model's dot is never free, so it is dropped before the search. A place over the frontier
  // line counts as farther away, so it is taken only when nothing nearer is free. The nearest places come first.
  const spots = points.map((point, index) => {
    if (point.width > frame.right - frame.left - 4) return [];
    return spotsFor(point, frame, leftToRight.indexOf(index) % 2 === 1)
      .filter((spot) => dots.every((dot, at) => at === index || clear(spot, dot)))
      .map((spot) => (lines.every((line) => clear(spot, line)) ? spot : { ...spot, far: spot.far + ON_LINE }))
      .sort((a, b) => a.far - b.far);
  });
  const weight = points.map((point) => (point.front ? 3 : 1));
  // The model with the fewest places chooses first.
  const order = [...leftToRight].sort((a, b) => spots[a].length - spots[b].length);
  // The least the models still to choose can add. A way through that cannot beat the best one found is left early.
  const toCome = order.map(() => 0).concat(0);
  for (let at = order.length - 1; at >= 0; at--) {
    toCome[at] = toCome[at + 1] + weight[order[at]] * (spots[order[at]][0]?.far ?? UNNAMED);
  }
  const tags: (Spot | null)[] = points.map(() => null);
  const taken: Box[] = [];
  let best = { far: Infinity, tags };
  let steps = 0;
  const walk = (at: number, far: number) => {
    // The first way through always ends, so there is a set of places to return when the steps run out.
    if (far + toCome[at] >= best.far || steps++ > 200_000) return;
    if (at === order.length) {
      best = { far, tags: [...tags] };
      return;
    }
    const index = order[at];
    for (const spot of spots[index]) {
      const next = far + weight[index] * spot.far;
      if (next + toCome[at + 1] >= best.far) break;
      if (!taken.every((other) => clear(spot, other))) continue;
      tags[index] = spot;
      taken.push(spot, ...(spot.lead ? [spot.lead] : []));
      walk(at + 1, next);
      taken.length -= spot.lead ? 2 : 1;
    }
    tags[index] = null;
    walk(at + 1, far + weight[index] * UNNAMED);
  };
  walk(0, 0);
  return best.tags;
}

/** Ticks at a round step of 5 or more, no more than seven of them however long the axis is. */
function linearTicks(low: number, high: number): number[] {
  const rough = (high - low) / 6;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(5, [1, 2, 2.5, 5, 10].map((times) => times * power).find((size) => size >= rough) ?? 5);
  const ticks: number[] = [];
  for (let tick = Math.ceil(low / step) * step; tick <= high; tick += step) ticks.push(tick);
  return ticks;
}

/** One drawing of the plot: the score of each model against what it costs, or against the time it takes. */
function chart(rows: Row[], marks: Marks, esc: Helpers['esc'], { mode, front }: View, size: Size): string {
  const { width, height, pad, kind, maxChars } = size;
  const axis = AXES[mode];
  const shown = rows.filter((row) => axis.of(row) > 0);
  const frame = { left: pad.left, right: width - pad.right, top: pad.top, bottom: height - pad.bottom };
  const low = Math.min(...shown.map((row) => Math.min(row.score, row.ci95?.[0] ?? row.score)));
  const high = Math.max(...shown.map((row) => Math.max(row.score, row.ci95?.[1] ?? row.score)));
  const y0 = Math.max(0, Math.floor((low - 3) / 10) * 10);
  const y1 = Math.min(100, Math.ceil((high + 3) / 10) * 10);
  const values = shown.map(axis.of);
  const [least, most] = [Math.min(...values), Math.max(...values)];
  const margin = Math.max((most - least) * 0.14, 5);
  let [x0, x1] = axis.log
    ? [Math.log10(least) - 0.17, Math.log10(most) + 0.17]
    : [Math.max(0, least - margin), most + margin];
  const inView = (tick: number) => Math.log10(tick) >= x0 && Math.log10(tick) <= x1;
  // Costs that all lie between two ticks would leave the axis without a line, so it is widened to the ticks on
  // either side.
  if (axis.log && !X_TICKS.some(inView)) {
    const below = X_TICKS.filter((tick) => tick < least).at(-1);
    const above = X_TICKS.find((tick) => tick > most);
    if (below) x0 = Math.log10(below) - 0.03;
    if (above) x1 = Math.log10(above) + 0.03;
  }
  const along = (value: number) => ((axis.log ? Math.log10(value) : value) - x0) / (x1 - x0);
  const x = (value: number) => frame.left + along(value) * (frame.right - frame.left);
  const y = (score: number) => frame.bottom - ((score - y0) / (y1 - y0)) * (frame.bottom - frame.top);
  const at = (value: number) => value.toFixed(1);

  const yTicks: number[] = [];
  for (let tick = y0; tick <= y1; tick += 10) yTicks.push(tick);
  const xTicks = axis.log ? X_TICKS.filter(inView) : linearTicks(x0, x1);
  // Every tick keeps its line. A label that would run into the one before it is not printed, and a label at
  // the edge is moved in so that it ends with the drawing.
  let printedTo = -Infinity;
  const xLabel = (tick: number) => {
    const half = (axis.tick(tick).length * 6.8) / 2;
    const middle = Math.min(x(tick), width - half);
    if (middle - half < printedTo + 6) return '';
    printedTo = middle + half;
    return `<text class="tick" x="${at(middle)}" y="${frame.bottom + 17}" text-anchor="middle">${axis.tick(tick)}</text>`;
  };
  const grid = [
    ...yTicks.map(
      (tick) =>
        `<line class="grid" x1="${frame.left}" x2="${frame.right}" y1="${at(y(tick))}" y2="${at(y(tick))}"/><text class="tick" x="${frame.left - 8}" y="${at(y(tick) + 4)}" text-anchor="end">${tick}%</text>`
    ),
    ...xTicks.map(
      (tick) =>
        `<line class="grid" x1="${at(x(tick))}" x2="${at(x(tick))}" y1="${frame.top}" y2="${frame.bottom}"/>${xLabel(tick)}`
    ),
  ].join('');

  const points: Point[] = shown.map((row) => {
    const name = shortName(row.label, maxChars);
    return {
      row,
      name,
      x: x(axis.of(row)),
      y: y(row.score),
      front: front.includes(row),
      width: textWidth(name) + TAG_PAD,
    };
  });
  // The line starts at the first model on the frontier and steps up at each one after it: between two of them
  // the best score there is still the lower one. From the last model it runs on to the edge.
  const corners = front.flatMap((row, index) => [
    ...(index > 0 ? [[x(axis.of(row)), y(front[index - 1].score)]] : []),
    [x(axis.of(row)), y(row.score)],
  ]);
  const last = corners.at(-1);
  if (last) corners.push([frame.right, last[1]]);
  const line = corners.length
    ? `<polyline class="frontier" points="${corners.map(([px, py]) => `${at(px)},${at(py)}`).join(' ')}"/>`
    : '';
  const steps = corners.slice(1).map(([px, py], index) => {
    const [qx, qy] = corners[index];
    return {
      left: Math.min(px, qx) - 1,
      right: Math.max(px, qx) + 1,
      top: Math.min(py, qy) - 1,
      bottom: Math.max(py, qy) + 1,
      thin: true,
    };
  });
  const tags = placeTags(points, frame, steps);
  // The interval of a score is a line through its dot. A line for every model at once hides the plot, so the
  // page shows the line of the model that is pointed at. The table has every interval in numbers.
  const whiskers = points
    .flatMap(({ row, x: px }) =>
      row.ci95
        ? [
            `<line class="whisker" data-m="${rows.indexOf(row) + 1}" x1="${at(px)}" x2="${at(px)}" y1="${at(y(row.ci95[0]))}" y2="${at(y(row.ci95[1]))}"/>`,
          ]
        : []
    )
    .join('');
  const dots = points
    .map(({ row, name, x: cx, y: cy, front: onFront, width: wide }, index) => {
      const interval = row.ci95 ? `, 95% interval ${round1(row.ci95[0])} to ${round1(row.ci95[1])}` : '';
      const tip = esc(`${row.label}: ${round1(row.score)}% of sites, ${axis.unit(row)}${interval}`);
      const tag = tags[index];
      const above = tag ? tag.top < cy : false;
      const lead = tag?.lead
        ? `<line class="lead" x1="${at(cx)}" x2="${at(cx)}" y1="${at(above ? tag.bottom : cy + DOT)}" y2="${at(above ? cy - DOT : tag.top)}"/>`
        : '';
      const label = tag
        ? `${lead}<g class="tag"><rect x="${at(tag.left)}" y="${at(tag.top)}" width="${wide}" height="${TAG_H}" rx="4"/><use href="#${marks.id(row)}" x="${at(tag.left + 3)}" y="${at(tag.top + 2)}" width="14" height="14"/><text x="${at(tag.left + 21)}" y="${at(tag.top + 13)}">${esc(name)}</text></g>`
        : '';
      return `<g class="pt${onFront ? ' front' : ''}${row.ranked ? '' : ' open'}" data-m="${rows.indexOf(row) + 1}" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}"><circle cx="${at(cx)}" cy="${at(cy)}" r="${DOT}"/>${label}</g>`;
    })
    .join('');

  const summary = shown.map((row) => `${row.label} ${round1(row.score)}% at ${axis.unit(row)}`).join('; ');
  return `<svg class="${kind}" viewBox="0 0 ${width} ${height}" role="group" aria-label="${esc(`Sites passed against ${mode} per site for each model. ${summary}.`)}">
      <text class="axis" x="0" y="11">Sites passed</text>
      ${grid}
      ${whiskers}
      ${line}
      ${dots}
      <text class="axis" x="${at((frame.left + frame.right) / 2)}" y="${height - 6}" text-anchor="middle">${axis.title}</text>
    </svg>`;
}

/**
 * The plot, drawn against cost and against time, each in two sizes so the text stays readable on a phone.
 * Two radio buttons and CSS show one drawing at a time, so the switch works without a script. The table
 * follows the same buttons, so it gets the views that are drawn, each with the models on its frontier.
 */
function plot(rows: Row[], marks: Marks, esc: Helpers['esc']): { views: View[]; html: string } {
  const sizes: Size[] = [
    { width: 514, height: 350, pad: { left: 40, right: 10, top: 24, bottom: 44 }, kind: 'wide', maxChars: 26 },
    { width: 340, height: 316, pad: { left: 36, right: 6, top: 26, bottom: 46 }, kind: 'narrow', maxChars: 15 },
  ];
  // A view is drawn when two models or more have its number. Its frontier runs from the lowest cost or time up.
  const views: View[] = MODES.filter((mode) => rows.filter((row) => AXES[mode].of(row) > 0).length > 1).map((mode) => ({
    mode,
    front: frontier(rows, AXES[mode].of).sort((a, b) => AXES[mode].of(a) - AXES[mode].of(b) || a.score - b.score),
  }));
  if (views.length === 0) return { views, html: '' };
  const both = views.length > 1;
  const on = ({ mode }: View) => (both ? ` class="on-${mode}"` : '');
  const hollow = rows.some((row) => !row.ranked && MODES.some((mode) => AXES[mode].of(row) > 0))
    ? '<span class="m-key open"><i></i>Score does not cover every site</span>'
    : '';
  // With no ranked model there is no frontier, and so no key for one.
  const key = views.some((view) => view.front.length > 0)
    ? `<span class="m-key"><i></i>${views.map((view) => `<span${on(view)}>Best score for the ${view.mode}</span>`).join('')}</span>`
    : '';
  const button = ({ mode }: View, index: number) =>
    `<label><input class="vh" type="radio" name="m-x" value="${mode}"${index === 0 ? ' checked' : ''}><span>${capital(mode)}</span></label>`;
  const drawings = (view: View) => sizes.map((size) => chart(rows, marks, esc, view, size)).join('\n    ');
  const html = `<div class="m-plot">
    <div class="m-plot-head">
      <h3>${views.map((view) => `<span${on(view)}>Score against ${view.mode}</span>`).join('')}</h3>
      <div class="m-keys">${key}${hollow}</div>
      ${both ? `<div class="m-seg" role="radiogroup" aria-label="What the score is set against">${views.map(button).join('')}</div>` : ''}
    </div>
    ${views.map((view) => `<figure class="plot${both ? ` on-${view.mode}` : ''}">\n    ${drawings(view)}\n    </figure>`).join('\n    ')}
  </div>`;
  return { views, html };
}

/**
 * The table: one row per model, in numbers. The plot carries the picture, so the table has no bars. A model on
 * the frontier of the drawing that is showing carries a dot by its name.
 */
function leaderboard(rows: Row[], marks: Marks, esc: Helpers['esc'], views: View[]): string {
  const body = rows
    .map((row, index) => {
      const runs =
        row.runScores.length > 1
          ? `Run by run: ${row.runScores.map((score) => `${round1(score)}%`).join(', ')}`
          : `${row.passed} of ${plural(row.graded, 'graded run')} passed`;
      const interval = row.ci95
        ? `<small aria-hidden="true">${round1(row.ci95[0])}&ndash;${round1(row.ci95[1])}</small><span class="vh">, 95% interval ${round1(row.ci95[0])} to ${round1(row.ci95[1])}</span>`
        : '';
      const unranked = `${plural(row.ungraded, 'site')} not graded, so not ranked`;
      const gap = row.ranked ? (row.open > 0 ? `${plural(row.open, 'run')} not graded` : '') : unranked;
      const onFront = views
        .filter((view) => view.front.includes(row))
        .map(
          ({ mode }) =>
            `<i class="lb-front${views.length > 1 ? ` on-${mode}` : ''}" data-tip="Best score for the ${mode}"><span class="vh">, best score for the ${mode}</span></i>`
        )
        .join('');
      // The mark for the frontier stays on the line of the name's last word.
      const words = esc(row.label).split(' ');
      const name = `${words.slice(0, -1).join(' ')} <span class="nw">${words.at(-1)}${onFront}</span>`.trim();
      // A narrow screen has no column headings, so there each number says what it is per, in as few letters as the headings use.
      const per = '<small>/site</small>';
      const cost = AXES.cost.of(row);
      const seconds = AXES.time.of(row);
      return `<div class="lb-row" role="row" data-m="${index + 1}">
      <span class="lb-rank" role="cell">${row.rank ?? '<span class="vh">not ranked</span>&ndash;'}</span>
      <span class="lb-model" role="cell">${marks.mark(row, 18)}<span><strong>${name}</strong><small>${esc(row.vendor)}</small>${gap ? `<span class="who agent">${gap}</span>` : ''}</span></span>
      <span class="lb-score" role="cell" tabindex="0" data-tip="${esc(runs)}"><b>${round1(row.score)}%</b>${interval}<span class="vh">. ${esc(runs)}</span></span>
      <span class="lb-num lb-cost" role="cell">${cost > 0 ? `${money(cost)}${per}` : 'n/a'}</span>
      <span class="lb-num lb-time" role="cell">${seconds > 0 ? `${Math.round(seconds)} s${per}` : 'n/a'}</span>
    </div>`;
    })
    .join('\n');
  const intervals = rows.some((row) => row.ci95) ? '<small>95% interval</small>' : '';
  return `<div class="lb" role="table" aria-label="Score, cost and time for each model">
    <div class="lb-row lb-head" role="row"><span role="columnheader"><span class="vh">Rank</span></span><span role="columnheader">Model</span><span class="lb-num" role="columnheader">Sites passed${intervals}</span><span class="lb-num" role="columnheader">$/site</span><span class="lb-num" role="columnheader">Time/site</span></div>
${body}
  </div>`;
}

function siteGrid(board: ModelBoard, marks: Marks, { esc, logo, name }: Helpers): string {
  const { rows, runs } = board;
  type Cell = Row['perTask'][string];
  const every = (site: string, test: (cell: Cell) => boolean) => rows.every((row) => test(row.perTask[site]));
  // Sites every model passed in every run come first, then the sites that split the models, then the sites no
  // model passed. A site where a model has no graded run says nothing about all of them, so those come last.
  const group = (site: string) => {
    if (!every(site, (cell) => cell.graded > 0)) return 3;
    if (every(site, (cell) => cell.passed === cell.graded)) return 0;
    return every(site, (cell) => cell.passed === 0) ? 2 : 1;
  };
  const passes = (site: string) => rows.reduce((sum, row) => sum + row.perTask[site].passed, 0);
  const sites = [...board.tasks].sort(
    (a, b) => group(a) - group(b) || passes(b) - passes(a) || name(a).localeCompare(name(b))
  );
  const gap = (site: string, index: number) => (index > 0 && group(site) !== group(sites[index - 1]) ? ' g-gap' : '');
  const count = (which: number) => sites.filter((site) => group(site) === which).length;
  const one = rows.length === 1;
  const groups: [number, string][] = [
    [count(0), one ? 'passed in every run' : 'every model passed'],
    [count(1), one ? 'passed in some runs' : runs === 1 ? 'split the models' : 'split the models or their runs'],
    [count(2), one ? 'not passed' : 'no model passed'],
    [count(3), one ? 'not graded' : 'not graded for every model'],
  ];
  const summary = groups
    .filter(([found]) => found > 0)
    .map(([found, what]) => `<span><b>${found}</b> ${what}</span>`)
    .join('');
  // A logo is as wide as the narrowest column, so the columns can share a narrow card.
  const head = sites
    .map(
      (site, index) =>
        `<span class="g-site${gap(site, index)}" role="columnheader" data-tip="${esc(name(site))}">${logo(site, 18)}<span class="vh">${esc(name(site))}</span></span>`
    )
    .join('');
  // A cell is filled from the bottom by the share of its runs that passed, so it reads without its colour.
  const level = (share: number) => (share === 1 ? 'full' : share === 0 ? 'zero' : 'part');
  const filled = (share: number, extra = '') =>
    `<i class="g-cell ${level(share)}${extra}" style="--pass:${share.toFixed(3)}"`;
  const body = rows
    .map((row, at) => {
      const cells = sites
        .map((site, index) => {
          const cell = row.perTask[site];
          if (cell.graded === 0) {
            return `<i class="g-cell none${gap(site, index)}" role="cell" data-tip="${esc(`${name(site)}: not graded`)}"><span class="vh">not graded</span></i>`;
          }
          return `${filled(cell.passed / cell.graded, gap(site, index))} role="cell" data-tip="${esc(`${name(site)}: ${cell.passed} of ${plural(cell.graded, 'run')} passed`)}"><span class="vh">${cell.passed} of ${cell.graded}</span></i>`;
        })
        .join('');
      return `<div class="g-row" role="row" data-m="${at + 1}"><span class="g-name" role="rowheader">${marks.mark(row, 16)}<span>${esc(row.label)}</span></span>${cells}</div>`;
    })
    .join('\n');
  const keys: [number, string][] =
    runs === 1
      ? [
          [1, 'Passed'],
          [0, 'Did not pass'],
        ]
      : [
          [1, 'Passed every run'],
          [0.5, 'Passed some runs, filled by their share'],
          [0, 'Passed none'],
        ];
  const open = rows.some((row) => row.ungraded > 0) ? '<li><i class="g-cell none"></i>Not graded</li>' : '';
  const breaks = sites.filter((site, index) => gap(site, index)).length;
  // The grid stands in a frame of its own, whose right edge the page fades while the grid has more to scroll to.
  return `<div class="g-head-row"><h3 class="g-title">Which model passed which site</h3><p class="g-sum">${summary}</p></div>
  <div class="g-wrap"><div class="scroll g-scroll"><div class="g-grid" role="table" aria-label="Runs passed by each model at each site" style="--g-n:${sites.length};--g-breaks:${breaks}">
    <div class="g-row g-head" role="row"><span class="g-name" role="columnheader">Site</span>${head}</div>
${body}
  </div></div></div>
  <ul class="legend g-legend">${keys.map(([share, text]) => `<li>${filled(share)}></i>${text}</li>`).join('')}${open}</ul>`;
}

/** Returns the section's HTML, or an empty string when there is no board to show. */
/** When the runs of a board were made: one day, or the first day to the last. */
function datesOf(rows: Row[]): string {
  const started = rows.flatMap((row) => (row.started ? [row.started] : [])).sort()[0];
  const ended = rows
    .flatMap((row) => (row.ended ? [row.ended] : []))
    .sort()
    .at(-1);
  if (!started || !ended) return '';
  return day(started) === day(ended) ? day(started) : `${day(started)} to ${day(ended)}`;
}

/** What the board covers, in the few words that stand over it. */
const coverage = ({ rows, runs, tasks }: ModelBoard): string[] =>
  [
    plural(rows.length, 'model'),
    plural(tasks.length, 'site'),
    `${runs === 1 ? 'one run' : `${runs} runs`} per site`,
    datesOf(rows),
  ].filter(Boolean);

/**
 * What the rows say together, as the sentences that follow the lead: how far apart the scores are, how far apart
 * the costs, and which rows are not ranked. `name` writes a model's name for the place the sentences go to.
 */
function findings(rows: Row[], name: (row: Row) => string) {
  // Scores compare only when they cover the same sites, so the findings are read from the ranked rows.
  const ranked = rows.filter((row) => row.ranked);
  const unranked = rows.filter((row) => !row.ranked);
  const scores = ranked.map((row) => row.score);
  const intervals = ranked.flatMap((row) => (row.ci95 ? [row.ci95] : []));
  const overlap =
    intervals.length === ranked.length &&
    Math.max(...intervals.map(([low]) => low)) <= Math.min(...intervals.map(([, high]) => high));
  const range = Math.max(...scores) - Math.min(...scores);
  const within =
    range === 0
      ? ' The models all have the same score.'
      : ` The scores sit within ${points(Math.max(range, 0.1))} of each other${overlap ? ', and their 95% intervals overlap' : ''}.`;
  const close = ranked.length > 1 ? within : '';
  const costs = ranked.map(AXES.cost.of).filter((cost) => cost > 0);
  const spread = costs.length > 1 ? Math.round(Math.max(...costs) / Math.min(...costs)) : 0;
  const price = spread > 1 ? ` The cost per site differs ${spread}-fold.` : '';
  const why =
    unranked.length === 1
      ? 'is listed last without a rank: its score does'
      : 'are listed last without a rank: their scores do';
  const held = unranked.length ? ` ${list(unranked.map(name))} ${why} not cover every site.` : '';
  return { ranked, scores, costs, text: `${close}${price}${held}` };
}

/** What stands first under the heading, on the page and in the README. */
const lead = (browser: string, found: string) =>
  `Here the browser stays the same and the model changes. Every model drove the same agent, with the same prompt, tools and limits, through ${browser}.${found}`;

/** How the numbers were measured: a name and what to know about it, in plain sentences. */
function measured(board: ModelBoard, { ranked, scores, costs }: ReturnType<typeof findings>): [string, string][] {
  const { runs, tasks } = board;
  const tries = runs * tasks.length;
  const rate = board.rateDate ? ` at list prices read on ${day(board.rateDate)}` : '';
  const byCost = costs.length === ranked.length ? ' and are listed by cost, lowest first' : '';
  const shared = new Set(scores).size < scores.length ? ` Models on the same score share a rank${byCost}.` : '';
  const score =
    runs === 1
      ? 'The share of sites passed in one run, so a single try decides each site.'
      : `The share of sites passed, averaged over the ${runs} runs.`;
  return [
    ['Score', `${score}${shared}`],
    [
      'Interval',
      runs === 1 ? '95%, over sites.' : `95%, over sites, so ${tries} runs are not read as ${tries} independent tries.`,
    ],
    ['Cost', `Model tokens${rate}, with cached and uncached input priced apart. Browser time is not in it.`],
    ['Time', 'From the agent getting the task to its answer.'],
    ['What counts', 'Failed runs count in score, cost and time. Runs the harness could not grade are left out.'],
  ];
}

export function modelsSection(file: unknown, helpers: Helpers): string {
  if (!file) return '';
  const board = readBoard(file);
  const { rows } = board;
  if (rows.length === 0) return '';
  const { esc, repoUrl } = helpers;
  const browser = browserOf(rows, helpers.sessionConfig);
  const marks = vendorMarks(rows, helpers);
  const meta = coverage(board)
    .map((fact) => `<span>${fact}</span>`)
    .join('');
  const found = findings(rows, (row) => esc(row.label));
  const settings = browser.path ? `The session settings are in <code>${esc(browser.path)}</code>.` : '';
  const method = [
    ...measured(board, found),
    [
      'Data',
      `${settings} <a href="${esc(repoUrl)}/tree/main/published/models">The table behind this section is in the repository.</a>`.trim(),
    ],
  ];
  const drawn = plot(rows, marks, esc);
  return `<section id="models" class="panel">
  ${marks.defs}
  <div class="panel-head"><p class="eyebrow">${meta}</p><h2>Same browser, ${inWords(rows.length)} ${rows.length === 1 ? 'model' : 'models'}: who reaches the payment page, and at what cost?</h2><p>${lead(browser.name, found.text)}</p></div>
  <div class="m-card">
  ${picks(rows, marks, esc)}
  <div class="m-main${drawn.html ? '' : ' m-solo'}">
  ${drawn.html}
  ${leaderboard(rows, marks, esc, drawn.views)}
  </div>
  </div>
  ${siteGrid(board, marks, helpers)}
  <details class="m-method" open><summary>How this was measured</summary><dl>${method.map(([term, text]) => `<div><dt>${term}</dt><dd>${text}</dd></div>`).join('')}</dl></details>
</section>`;
}

/** A cell of a Markdown table. A bar in a name would end the cell. */
const mdCell = (text: string) => text.replace(/\|/g, '\\|');
/** A name, or a number with its unit, stays on one line. A table too wide for its place then wraps the names of its columns. */
const unbroken = (text: string) => text.replace(/ /g, '&nbsp;');

/**
 * The board as the README shows it, in the words of the page: the heading, what was held still, the table, and
 * how the numbers were measured. Empty when there is no board row to show.
 *
 * `page` is the address of the Models section on the results page, `folder` the board's folder in the
 * repository, and `note` anything more to say about the data.
 */
export function readmeModels(
  file: unknown,
  options: { sessionConfig: Helpers['sessionConfig']; page: string; folder: string; note?: string }
): string {
  if (!file) return '';
  const board = readBoard(file);
  const { rows } = board;
  if (rows.length === 0) return '';
  const browser = browserOf(rows, options.sessionConfig);
  const found = findings(rows, (row) => row.label);
  const intervals = rows.some((row) => row.ci95);
  const head = [
    'Rank',
    'Model',
    'Score',
    ...(intervals ? ['95% interval'] : []),
    'Runs passed',
    'Cost/site',
    'Time/site',
  ];
  const lines = rows.map((row) => {
    const cost = AXES.cost.of(row);
    const seconds = AXES.time.of(row);
    const gap = row.ranked ? (row.open > 0 ? ` (${plural(row.open, 'run')} not graded)` : '') : ' (not ranked)';
    return [
      String(row.rank ?? ''),
      `${unbroken(mdCell(row.label))}${gap}`,
      `${round1(row.score)}%`,
      ...(intervals ? [row.ci95 ? unbroken(`${round1(row.ci95[0])} to ${round1(row.ci95[1])}`) : ''] : []),
      unbroken(`${row.passed} of ${row.graded}`),
      cost > 0 ? money(cost) : 'n/a',
      seconds > 0 ? unbroken(`${Math.round(seconds)} s`) : 'n/a',
    ];
  });
  const table = [head, head.map((_, column) => (column === 1 ? ':---' : ':---:')), ...lines]
    .map((line) => `| ${line.join(' | ')} |`)
    .join('\n');
  const settings = browser.path ? `The session settings are in [\`${browser.path}\`](${browser.path}). ` : '';
  const note = options.note ? ` ${options.note}` : '';
  const facts = [
    ...measured(board, found),
    ['Data', `${settings}The table behind this board is in [\`${options.folder}\`](${options.folder}).${note}`],
  ];
  return [
    `### Same browser, ${inWords(rows.length)} ${rows.length === 1 ? 'model' : 'models'}`,
    '',
    lead(browser.name, found.text),
    '',
    table,
    '',
    `${capital(coverage(board).join(', '))}. The plot of score against cost and time, and the grid of which model passed which site, are on the [results page](${options.page}).`,
    '',
    '<details>',
    '<summary>How this was measured</summary>',
    '',
    ...facts.map(([term, text]) => `- **${term}.** ${text}`),
    '',
    '</details>',
  ].join('\n');
}
