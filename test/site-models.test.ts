import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelsSection } from '../site/models.js';
import { buildBoard } from '../src/live/board.js';
import type { RunRecord } from '../src/live/run.js';
import { escapeHtml } from '../src/live/util.js';

const helpers = {
  esc: escapeHtml,
  logo: (site: string) => `<img alt="" src="logos/${site}.png">`,
  name: (site: string) => ({ 'a.com': 'Air A', 'b.com': 'Air B' })[site] ?? site,
  sessionConfig: (setup: string) =>
    setup === 'anchor-mac' ? { path: 'configs/anchor/mac.json', hardware: 'mac' } : null,
  repoUrl: 'https://example.com/repo',
};
const section = (board: unknown): string => modelsSection(board, helpers);

const row = (label: string, score: number, cost: number | null, passed: Record<string, number>, graded = 2) => ({
  label,
  vendor: 'Vendor',
  browser: 'anchor-mac',
  score,
  ci95: [score - 10, score + 10],
  per_run_scores: [score, score],
  passed: Object.values(passed).reduce((sum, count) => sum + count, 0),
  graded: graded * Object.keys(passed).length,
  excluded_harness_errors: 0,
  missing: 0,
  cost_per_task_usd: cost,
  duration_s: { mean: 200.4, median: 190, p90: 300 },
  per_task: Object.fromEntries(Object.entries(passed).map(([site, count]) => [site, { graded, passed: count }])),
  first_run_at: '2026-12-29T12:00:00.000Z',
  last_run_at: '2026-12-30T02:00:00.000Z',
});

const board = (rows: unknown[], runs = 2) => ({
  runs,
  tasks: ['a.com', 'b.com'],
  rate_card: { date: '2026-12-28', currency: 'USD', unit: 'per 1M tokens' },
  rows,
});
const two = () => [
  row('Model <A>', 75, 0.5, { 'a.com': 2, 'b.com': 1 }),
  row('Model B', 50, 0.02, { 'a.com': 2, 'b.com': 0 }),
];

/** Every drawing of the plot, with the numbers, the dots and the interval lines it holds. */
function drawings(html: string) {
  const pairs = (drawing: string, pattern: RegExp) =>
    [...drawing.matchAll(pattern)].map((match) => match.slice(1).map(Number));
  return html
    .split('</svg>')
    .slice(0, -1)
    .map((drawing) => ({
      tags: pairs(drawing, /<circle class="tag" cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g).map(([x, y, r]) => ({
        x,
        y,
        r,
      })),
      dots: pairs(drawing, /<circle class="at" cx="([\d.]+)" cy="([\d.]+)"/g).map(([x, y]) => ({ x, y })),
      lines: pairs(drawing, /<line class="whisker" x1="([\d.]+)" x2="[\d.]+" y1="([\d.]+)" y2="([\d.]+)"/g).map(
        ([x, bottom, top]) => ({ x, bottom, top })
      ),
    }));
}

test('the models section is left out when there is no board row to show', () => {
  assert.equal(section(null), '');
  assert.equal(section(board([])), '');
  assert.equal(section(board([{ ...row('Model A', 75, 0.5, { 'a.com': 2, 'b.com': 1 }), score: null }])), '');
});

test('the models section draws every model in the plot, the table and the site grid', () => {
  const html = section(board(two()));
  assert.match(html, /<section id="models"/);
  assert.match(html, /Same browser, two models/);
  assert.match(html, /the same Anchor session on Mac hardware: 2 runs per site, 29 December 2026 to 30 December 2026/);
  assert.match(html, /The session settings are in <code>configs\/anchor\/mac\.json<\/code>\./);
  assert.match(html, /The scores sit within 25 points of each other\. The cost per site differs 25-fold\./);
  assert.match(
    html,
    /averaged over the 2 runs\. The interval is over sites, so 4 runs are not read as 4 independent tries/
  );
  assert.ok(html.includes('Model &lt;A&gt;') && !html.includes('Model <A>'));
  // One dot and one number per model in each of the two drawings of the plot.
  assert.equal(html.match(/class="point"/g)?.length, 4);
  assert.equal(html.match(/class="tag"/g)?.length, 4);
  assert.equal(html.match(/class="m-row" role="row"/g)?.length, 2);
  assert.match(html, /Air A: 2 of 2 runs passed/);
  assert.match(html, /Air B: 0 of 2 runs passed/);
  // A site passed in one of its two runs is half filled.
  assert.match(html, /class="g-cell part" style="--pass:0\.500" role="cell" data-tip="Air B: 1 of 2 runs passed"/);
  assert.match(html, /Passed every run.*Passed some runs.*Passed none/);
  assert.doesNotMatch(html, /Not graded<\/li>/);
  assert.match(html, /href="https:\/\/example\.com\/repo\/tree\/main\/published\/models"/);
  assert.match(html, /list prices read on 28 December 2026/);
  assert.doesNotMatch(html, /undefined|NaN|null/);
});

test('a model without a price still gets its table row, and no plot is drawn for one priced model', () => {
  const html = section(
    board([row('Model A', 75, 0.5, { 'a.com': 2, 'b.com': 1 }), row('Model B', 50, null, { 'a.com': 1, 'b.com': 0 })])
  );
  assert.doesNotMatch(html, /<svg/);
  assert.equal(html.match(/class="m-row" role="row"/g)?.length, 2);
  assert.match(html, /n\/a/);
  assert.doesNotMatch(html, /undefined|NaN/);
});

test('a board with one run per site says so and does not speak of averaged runs', () => {
  const once = (label: string, score: number, cost: number, passed: Record<string, number>) => ({
    ...row(label, score, cost, passed, 1),
    per_run_scores: [score],
  });
  const html = section(
    board(
      [once('Model A', 100, 0.5, { 'a.com': 1, 'b.com': 1 }), once('Model B', 50, 0.02, { 'a.com': 1, 'b.com': 0 })],
      1
    )
  );
  assert.match(html, /one run per site/);
  assert.match(html, /Score is the share of sites passed in one run, so a single try decides each site\./);
  assert.match(html, /Air A: 1 of 1 run passed/);
  assert.match(html, /<\/i>Passed<\/li><li>.*<\/i>Did not pass<\/li><\/ul>/);
  assert.doesNotMatch(html, /averaged over|independent tries|every run|some runs/);
});

test('a score that does not cover every site goes last, without a rank and out of the findings', () => {
  const partial = { ...row('Model C', 100, 0.1, { 'a.com': 2 }), excluded_harness_errors: 2 };
  const html = section(board([partial, ...two()]));
  // The file lists Model C first. The page lists it last.
  assert.ok(html.indexOf('<strong>Model C</strong>') > html.indexOf('<strong>Model B</strong>'));
  assert.match(html, /class="m-n open" aria-hidden="true">3</);
  assert.match(html, /1 site not graded, so not ranked/);
  assert.match(html, /The scores sit within 25 points of each other\./);
  assert.match(html, /Model C is listed last without a rank: its score does not cover every site\./);
  assert.equal(html.match(/class="point open"/g)?.length, 2);
  assert.match(html, /A hollow number is a score that does not cover every site\./);
  assert.match(html, /data-tip="Air B: not graded"><span class="vh">not graded<\/span>/);
  assert.match(html, /Not graded<\/li>/);
});

test('no number in the plot covers another number, a dot or another model\u2019s interval line', () => {
  // Three models on the same cost and score, one next to them, and two close together further left.
  const same = { 'a.com': 2, 'b.com': 1 };
  const html = section(
    board([
      row('A', 75, 0.5, same),
      row('B', 75, 0.5, same),
      row('C', 75, 0.5, same),
      row('D', 75, 0.52, same),
      row('E', 50, 0.02, same),
      row('F', 55, 0.023, same),
    ])
  );
  const both = drawings(html);
  assert.equal(both.length, 2);
  const [wide] = both;
  assert.equal(wide.tags.length, 6);
  for (const [index, tag] of wide.tags.entries()) {
    const inside = tag.x - tag.r >= 48 && tag.x + tag.r <= 486 && tag.y - tag.r >= 16 && tag.y + tag.r <= 416;
    assert.ok(inside, `number ${index + 1} is inside the plot`);
    for (const other of wide.tags.slice(index + 1)) {
      assert.ok(Math.hypot(tag.x - other.x, tag.y - other.y) >= 2 * tag.r, `number ${index + 1} covers another number`);
    }
  }
  // E and F do not share a cost, so each number has to stay off the other's interval line.
  for (const { tags, dots, lines } of both) {
    for (const index of [4, 5]) {
      const tag = tags[index];
      for (const line of lines) {
        const own = Math.abs(line.x - dots[index].x) < 0.05;
        const clear = Math.abs(tag.x - line.x) > tag.r || tag.y + tag.r < line.top || tag.y - tag.r > line.bottom;
        assert.ok(own || clear, `number ${index + 1} sits on an interval line`);
      }
    }
  }
});

test('a board that is not in the shape the board command writes stops the build', () => {
  const [first, second] = two();
  assert.throws(
    () => section(board([{ ...first, score: '75%" onmouseover="alert(1)' }, second])),
    /score of "Model <A>" is not a number/
  );
  assert.throws(
    () => section({ ...board(two()), tasks: ['a.com', '"><img src=x onerror=alert(1)>'] }),
    /is not a site name/
  );
  assert.throws(() => section({ ...board(two()), runs: '2' }), /runs is not a number/);
  assert.throws(() => section({ ...board(two()), runs: 0 }), /runs is not a whole number/);
  assert.throws(() => section({ runs: 2, rows: two() }), /a list of rows and a list of tasks/);
  assert.throws(
    () => section(board([{ ...first, first_run_at: 'yesterday' }, second])),
    /first run of "Model <A>" is not a date/
  );
});

test('a board whose rows ran in different browser setups is refused', () => {
  const [first, second] = two();
  assert.throws(
    () => section(board([first, { ...second, browser: 'anchor-stealth' }])),
    /its rows ran in more than one/
  );
  const mixed = two().map((entry) => ({ ...entry, browser: 'anchor-mac+local' }));
  assert.throws(() => section(board(mixed)), /its rows ran in more than one/);
  const local = section(board(two().map((entry) => ({ ...entry, browser: 'local' }))));
  assert.match(local, /through the same local Chromium: 2 runs per site/);
  assert.doesNotMatch(local, /Anchor session|session settings are in/);
  // An Anchor setup this repository has no settings file for is named without one.
  const other = section(board(two().map((entry) => ({ ...entry, browser: 'anchor-custom' }))));
  assert.match(other, /through the same Anchor browser session: 2 runs per site/);
  assert.doesNotMatch(other, /session settings are in/);
});

test('the section reads a board as the board command writes it', () => {
  const record = (
    agent: string,
    task: string,
    attempt: number,
    pass: boolean,
    outcome = pass ? 'pass' : 'stuck_at_flight'
  ) =>
    ({
      agent,
      setup: 'anchor-mac',
      task_id: task,
      attempt,
      pass,
      outcome,
      started_at: `2026-12-2${attempt}T10:00:00.000Z`,
      duration_ms: 200_000,
      agent_duration_ms: 100_000,
      steps: 40,
      false_completion: false,
      guard_breach: false,
      claim: { status: pass ? 'completed' : 'failed', stage: null, total: null, flight: null, failure_code: null },
      usage: {
        provider: 'test',
        model: agent,
        calls: 10,
        input_tokens: 1_000,
        cached_input_tokens: 20_000,
        cache_write_tokens: 4_000,
        output_tokens: 2_000,
      },
    }) as unknown as RunRecord;
  const price = { input: 8, cached_input: 0.2, cache_write: 10, output: 40 };
  const written = buildBoard({
    tasks: ['a.com', 'b.com'],
    runs: 2,
    resamples: 200,
    rates: {
      date: '2026-12-28',
      currency: 'USD',
      unit: 'per 1M tokens',
      models: { 'model-a': price, 'model-b': { ...price, output: 4 }, 'model-c': price },
    },
    records: [
      ...['model-a', 'model-b'].flatMap((agent) =>
        ['a.com', 'b.com'].flatMap((task) =>
          [1, 2].map((attempt) => record(agent, task, attempt, agent === 'model-a' || task === 'a.com'))
        )
      ),
      // Model C passed the one site it has a graded run at. It has no result for the other.
      record('model-c', 'a.com', 1, true),
      record('model-c', 'a.com', 2, true),
      record('model-c', 'b.com', 1, false, 'harness_error'),
    ],
  });
  assert.deepEqual(
    written.rows.map((entry) => [entry.agent, entry.rank, entry.score]),
    [
      ['model-a', 1, 100],
      ['model-b', 2, 50],
      ['model-c', null, 100],
    ]
  );
  const html = section(JSON.parse(JSON.stringify(written)));
  assert.match(html, /Same browser, three models/);
  assert.match(html, /the same Anchor session on Mac hardware: 2 runs per site, 21 December 2026 to 22 December 2026/);
  assert.match(html, /model-c is listed last without a rank/);
  assert.match(html, /1 site not graded, so not ranked/);
  assert.equal(html.match(/class="m-row" role="row"/g)?.length, 3);
  assert.doesNotMatch(html, /undefined|NaN|null/);
});
