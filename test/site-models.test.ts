import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { writeLiveSite } from '../site/live.js';
import { modelsSection } from '../site/models.js';
import { buildBoard } from '../src/live/board.js';
import type { RunRecord } from '../src/live/run.js';
import { escapeHtml } from '../src/live/util.js';

const repo = join(import.meta.dirname, '..');
const helpers = {
  esc: escapeHtml,
  logo: (site: string) => `<img alt="" src="logos/${site}.png">`,
  name: (site: string) => ({ 'a.com': 'Air A', 'b.com': 'Air B' })[site] ?? site,
  sessionConfig: (setup: string) =>
    setup === 'anchor-mac' ? { path: 'configs/anchor/mac.json', hardware: 'mac' } : null,
  // One vendor has a mark in the repository, the others get the first letter of their name.
  vendorIcon: (vendor: string) => (vendor === 'Marked' ? '<path d="M2 2h20v20H2z"/>' : null),
  repoUrl: 'https://example.com/repo',
};
const section = (board: unknown): string => modelsSection(board, helpers);

const row = (
  label: string,
  score: number,
  cost: number | null,
  passed: Record<string, number>,
  graded = 2,
  seconds = 200.4
) => ({
  label,
  vendor: 'Vendor',
  browser: 'anchor-mac',
  score,
  ci95: [Math.max(0, score - 10), Math.min(100, score + 10)],
  per_run_scores: [score, score],
  passed: Object.values(passed).reduce((sum, count) => sum + count, 0),
  graded: graded * Object.keys(passed).length,
  excluded_harness_errors: 0,
  missing: 0,
  cost_per_task_usd: cost,
  duration_s: { mean: seconds, median: 190, p90: 300 },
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
// Model A scores more and costs more. Model B is the faster of the two.
const two = () => [
  row('Model <A>', 75, 0.5, { 'a.com': 2, 'b.com': 1 }, 2, 300),
  row('Model B', 50, 0.02, { 'a.com': 2, 'b.com': 0 }, 2, 200.4),
];
// Two models on one score. Model B costs less, and both take the same time.
const level = () => [
  row('Model A', 75, 0.5, { 'a.com': 2, 'b.com': 1 }),
  row('Model B', 75, 0.02, { 'a.com': 1, 'b.com': 2 }),
];
const same = { 'a.com': 2, 'b.com': 1 };

const ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&ndash;': '\u2013',
  '&amp;': '&',
};
/** What a reader sees of a piece of the page: no tags, and none of the text kept for screen readers alone. */
const text = (html: string) =>
  html
    .replace(/<span class="vh">[^<]*<\/span>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:lt|gt|quot|ndash|amp);/g, (entity) => ENTITIES[entity])
    .replace(/\s+/g, ' ')
    .trim();
/**
 * The rows of the table, top to bottom: the model's number and name, its numbers as a reader sees them, and the
 * views whose frontier it is on.
 */
function tableRows(html: string) {
  return html
    .split('<div class="lb-row" role="row"')
    .slice(1)
    .map((part) => ({
      model: Number(part.match(/^ data-m="(\d+)"/)?.[1]),
      name: text(part.match(/<strong>(.*?)<\/strong>/s)?.[1] ?? ''),
      rank: text(part.match(/<span class="lb-rank" role="cell">(.*?)<\/span>\s*<span class="lb-model"/s)?.[1] ?? ''),
      front: [...part.matchAll(/class="lb-front(?: on-(\w+))?"/g)].map(([, view]) => view ?? 'only'),
      score: text(part.match(/<span class="lb-score"[^>]*><b>(.*?)<\/b>/s)?.[1] ?? ''),
      interval: text(part.match(/<small aria-hidden="true">(.*?)<\/small>/s)?.[1] ?? ''),
      cost: text(part.match(/<span class="lb-num lb-cost" role="cell">(.*?)<\/span>/s)?.[1] ?? ''),
      time: text(part.match(/<span class="lb-num lb-time" role="cell">(.*?)<\/span>/s)?.[1] ?? ''),
    }));
}
/** What is picked out above the table: the kind, the model or the tie, the sentence and the number. */
const picked = (html: string) =>
  [
    ...html.matchAll(
      /<div class="m-pick"><span class="m-pick-k">([^<]+)<\/span><strong>.*?<span>([^<]+)<\/span><\/strong><span class="m-pick-f">([^<]+)<\/span><b class="m-pick-v" aria-hidden="true">([^<]+)<\/b>/gs
    ),
  ].map((match) => match.slice(1));

type Box = { left: number; right: number; top: number; bottom: number };
const apart = (a: Box, b: Box, gap: number) =>
  a.right + gap <= b.left || b.right + gap <= a.left || a.bottom + gap <= b.top || b.bottom + gap <= a.top;
const SVG = /<svg class="(wide|narrow)" viewBox="0 0 (\d+) (\d+)"[^>]*>(.*?)<\/svg>/gs;
/**
 * Every drawing of the plot: its size, the corners of the frontier line, and for each model its dot, and its name
 * and the line to it when it has them.
 */
function drawings(html: string) {
  const dots =
    /<g class="pt[^"]*" data-m="(\d+)"[^>]*><circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"\/>(.*?)<\/g>(?=<g class="pt|\s*<text class="axis")/gs;
  return [...html.matchAll(SVG)].map(([, kind, width, height, body]) => ({
    kind,
    width: Number(width),
    height: Number(height),
    line: (body.match(/<polyline class="frontier" points="([^"]+)"/)?.[1] ?? '')
      .split(' ')
      .filter(Boolean)
      .map((corner) => corner.split(',').map(Number)),
    points: [...body.matchAll(dots)].map(([, model, cx, cy, r, rest]) => {
      const tag = rest.match(/<g class="tag"><rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/);
      const lead = rest.match(/<line class="lead" x1="([\d.]+)" x2="[\d.]+" y1="([\d.]+)" y2="([\d.]+)"/);
      const [x, y, radius] = [Number(cx), Number(cy), Number(r)];
      return {
        model: Number(model),
        name: rest.match(/<text [^>]*>([^<]*)<\/text>/)?.[1] ?? null,
        at: [x, y],
        dot: { left: x - radius, right: x + radius, top: y - radius, bottom: y + radius },
        tag: tag
          ? {
              left: Number(tag[1]),
              right: Number(tag[1]) + Number(tag[3]),
              top: Number(tag[2]),
              bottom: Number(tag[2]) + Number(tag[4]),
            }
          : null,
        lead: lead
          ? { left: Number(lead[1]) - 1, right: Number(lead[1]) + 1, top: Number(lead[2]), bottom: Number(lead[3]) }
          : null,
      };
    }),
  }));
}
/** The labels printed along the bottom of each wide drawing, left to right. */
const tickLabels = (html: string) =>
  [...html.matchAll(SVG)]
    .filter(([, kind]) => kind === 'wide')
    .map(([, , , , body]) =>
      [...body.matchAll(/<text class="tick" x="[\d.]+" y="[\d.]+" text-anchor="middle">([^<]+)<\/text>/g)].map(
        ([, label]) => label
      )
    );
/**
 * No name in a drawing may lie on another name, on another model's dot or on the line to another name, or leave
 * the drawing. The line to a name starts at the edge of its own dot, where a dot on the same score can stand
 * right beside it, so the line is judged from 3 units on.
 */
function assertNamesClear(html: string) {
  for (const { kind, width, height, points } of drawings(html)) {
    for (const point of points) {
      if (!point.tag) continue;
      const where = `the name of model ${point.model} in a ${kind} drawing`;
      const above = point.tag.top < point.at[1];
      const line =
        point.lead &&
        (above ? { ...point.lead, bottom: point.lead.bottom - 3 } : { ...point.lead, top: point.lead.top + 3 });
      const inside =
        point.tag.left >= 0 && point.tag.right <= width && point.tag.top >= 0 && point.tag.bottom <= height;
      assert.ok(inside, `${where} is inside the drawing`);
      for (const other of points) {
        if (other === point) continue;
        assert.ok(apart(point.tag, other.dot, 3), `${where} is clear of the dot of ${other.model}`);
        if (other.tag) assert.ok(apart(point.tag, other.tag, 3), `${where} is clear of the name of ${other.model}`);
        if (other.lead) {
          assert.ok(apart(point.tag, other.lead, 2), `${where} is clear of the line to the name of ${other.model}`);
        }
        if (line) assert.ok(apart(line, other.dot, 2), `the line to ${where} is clear of the dot of ${other.model}`);
      }
    }
  }
}

test('the models section is left out when there is no board row to show', () => {
  assert.equal(section(null), '');
  assert.equal(section(board([])), '');
  assert.equal(section(board([{ ...row('Model A', 75, 0.5, { 'a.com': 2, 'b.com': 1 }), score: null }])), '');
});

test('the models section draws every model in the plot, the table and the site grid', () => {
  const html = section(board(two()));
  assert.match(html, /<section id="models"/);
  assert.match(html, /Same browser, two models: who reaches the payment page/);
  assert.match(
    html,
    /<p class="eyebrow"><span>2 models<\/span><span>2 sites<\/span><span>2 runs per site<\/span><span>29 December 2026 to 30 December 2026<\/span><\/p>/
  );
  assert.match(
    html,
    /through the same Anchor session on Mac hardware\. The scores sit within 25 points of each other\. The cost per site differs 25-fold\./
  );
  assert.match(html, /The session settings are in <code>configs\/anchor\/mac\.json<\/code>\./);
  assert.match(html, /The share of sites passed, averaged over the 2 runs\./);
  assert.match(html, /95%, over sites, so 4 runs are not read as 4 independent tries\./);
  assert.ok(html.includes('Model &lt;A&gt;') && !html.includes('Model <A>'));
  // The plot is drawn against cost and against time, each in two sizes, and every drawing has both models with
  // their names.
  const all = drawings(html);
  assert.deepEqual(
    all.map((drawing) => drawing.kind),
    ['wide', 'narrow', 'wide', 'narrow']
  );
  for (const drawing of all) {
    assert.deepEqual(
      drawing.points.map((point) => [point.model, Boolean(point.tag)]),
      [
        [1, true],
        [2, true],
      ]
    );
  }
  assertNamesClear(html);
  // Each drawing holds the interval line of every model, for the page to show when a model is pointed at.
  assert.equal(html.match(/<line class="whisker" data-m="[12]"/g)?.length, 8);
  assert.deepEqual(
    tableRows(html).map((entry) => [entry.rank, entry.name]),
    [
      ['1', 'Model <A>'],
      ['2', 'Model B'],
    ]
  );
  assert.match(html, /Air A: 2 of 2 runs passed/);
  assert.match(html, /Air B: 0 of 2 runs passed/);
  // A site passed in one of its two runs is half filled. It starts the group of sites that split the models.
  assert.match(
    html,
    /class="g-cell part g-gap" style="--pass:0\.500" role="cell" data-tip="Air B: 1 of 2 runs passed"/
  );
  assert.match(
    html,
    /<p class="g-sum"><span><b>1<\/b> every model passed<\/span><span><b>1<\/b> split the models or their runs<\/span><\/p>/
  );
  // The grid says how many sites it has and how many groups start in it, for the stylesheet to size its columns.
  // It stands in a frame of its own, whose edge the page fades while the grid has more to scroll to.
  assert.match(
    html,
    /<div class="g-wrap"><div class="scroll g-scroll"><div class="g-grid" role="table"[^>]* style="--g-n:2;--g-breaks:1">/
  );
  assert.match(html, /Passed every run.*Passed some runs.*Passed none/);
  assert.doesNotMatch(html, /Not graded<\/li>/);
  assert.match(html, /list prices read on 28 December 2026/);
  assert.match(html, /href="https:\/\/example\.com\/repo\/tree\/main\/published\/models"/);
  assert.doesNotMatch(html, /undefined|NaN|null/);
});

test('the top score, the lowest cost and the fastest are picked out above the table, each only when the models differ in it', () => {
  assert.deepEqual(picked(section(board(two()))), [
    ['Top score', 'Model &lt;A&gt;', '75% of sites, 25 points above the next model', '75%'],
    ['Lowest cost', 'Model B', '$0.020 per site, 25 points below the top score', '$0.020'],
    ['Fastest', 'Model B', '200 s per site, 25 points below the top score', '200 s'],
  ]);
  // Models on one score share the top, so none is named for it. Models that take the same time have no fastest.
  const shared = section(board(level()));
  assert.deepEqual(picked(shared), [
    ['Top score', 'Two models tied', '75% of sites each', '75%'],
    ['Lowest cost', 'Model B', '$0.020 per site, at the top score', '$0.020'],
  ]);
  assert.doesNotMatch(shared.split('class="m-pick-f"')[0], /<use /);
  assert.match(shared, /The models all have the same score\./);
  assert.doesNotMatch(shared, /The scores sit within/);
  // With nothing but the score to tell the models apart, nothing is picked out.
  assert.deepEqual(picked(section(board(level().map((entry) => ({ ...entry, cost_per_task_usd: 0.5 }))))), []);
  // A gap of one is one point.
  const near = section(board([two()[0], { ...two()[1], score: 74, ci95: [64, 84] }]));
  assert.deepEqual(
    picked(near).map(([, , fact]) => fact),
    [
      '75% of sites, 1 point above the next model',
      '$0.020 per site, 1 point below the top score',
      '200 s per site, 1 point below the top score',
    ]
  );
  assert.match(near, /The scores sit within 1 point of each other/);
  // A gap too small to print is not printed as none.
  const hair = section(
    board([
      { ...two()[0], score: 66.67, ci95: [60, 70] },
      { ...two()[1], score: 66.65, ci95: [60, 70] },
    ])
  );
  assert.deepEqual(
    picked(hair).map(([, , fact]) => fact),
    [
      '66.7% of sites, under 0.1 points above the next model',
      '$0.020 per site, under 0.1 points below the top score',
      '200 s per site, under 0.1 points below the top score',
    ]
  );
  assert.match(hair, /The scores sit within 0\.1 points of each other/);
});

test('the lowest cost and the fastest are picked on the numbers as the page prints them', () => {
  // Models A and B print the same cost and the same time, though B is a hair under A in both. The higher one is
  // named.
  const close = [row('Model A', 75, 0.0124, same, 2, 200.4), row('Model B', 50, 0.0121, same, 2, 200.2)];
  const html = section(board([...close, row('Model C', 40, 0.5, same, 2, 300)]));
  assert.deepEqual(
    picked(html).map((found) => found.slice(0, 3)),
    [
      ['Top score', 'Model A', '75% of sites, 25 points above the next model'],
      ['Lowest cost', 'Model A', '$0.012 per site, at the top score'],
      ['Fastest', 'Model A', '200 s per site, at the top score'],
    ]
  );
  // Two models that print one cost and one time have neither picked out, so nothing is.
  assert.deepEqual(picked(section(board(close))), []);
  // A cost of nothing is no cost: the table has none for that model, and the lowest cost is read from the others.
  const free = section(
    board([row('Model A', 75, 0, same), row('Model B', 50, 0.02, same, 2, 300), row('Model C', 40, 0.5, same, 2, 300)])
  );
  assert.deepEqual(
    tableRows(free).map((entry) => entry.cost),
    ['n/a', '$0.020/site', '$0.50/site']
  );
  assert.deepEqual(
    picked(free).map(([kind, name]) => [kind, name]),
    [
      ['Top score', 'Model A'],
      ['Lowest cost', 'Model B'],
      ['Fastest', 'Model A'],
    ]
  );
});

test('models on the same score share a rank and are listed by cost, whatever order the file has them in', () => {
  const third = row('Model C', 50, 0.1, { 'a.com': 2, 'b.com': 0 });
  const html = section(board([third, { ...third, label: 'Model D', cost_per_task_usd: 0.05 }, ...level()]));
  assert.deepEqual(
    tableRows(html).map((entry) => [entry.rank, entry.name]),
    [
      ['1', 'Model B'],
      ['1', 'Model A'],
      ['3', 'Model D'],
      ['3', 'Model C'],
    ]
  );
  assert.match(
    html,
    /averaged over the 2 runs\. Models on the same score share a rank and are listed by cost, lowest first\./
  );
  // The table numbers its rows from the top, and the plot and the site grid number the models the same way.
  assert.deepEqual(
    tableRows(html).map((entry) => entry.model),
    [1, 2, 3, 4]
  );
  assert.match(html, /<g class="pt front" data-m="1"[^>]*aria-label="Model B: /);
  assert.match(
    html,
    /<div class="g-row" role="row" data-m="4"><span class="g-name" role="rowheader">.*?<span>Model C<\/span>/
  );
  assert.doesNotMatch(section(board(two())), /share a rank/);
});

test('the frontier line starts at its first model, steps up at each one after it and runs on to the edge', () => {
  // Model B costs less and scores less, so the line starts at its dot and steps up where Model A stands.
  for (const { line, points, width } of drawings(section(board(two())))) {
    const [high, low] = points.map((point) => point.at);
    assert.deepEqual(line.slice(0, 3), [low, [high[0], low[1]], high]);
    assert.equal(line.length, 4);
    assert.equal(line[3][1], high[1]);
    assert.ok(line[3][0] > high[0] && line[3][0] < width);
  }
  // On one score the cheaper model is alone on the frontier, and the line runs level from its dot through the other.
  const [cost] = drawings(section(board(level())));
  const [cheap, dear] = cost.points.map((point) => point.at);
  assert.deepEqual(cost.line[0], cheap);
  assert.equal(cost.line.length, 2);
  assert.ok(cost.line[1][0] > dear[0] && cost.line[1][1] === dear[1]);
});

test('a name above or below its dot is joined to it by a line from the dot to the name', () => {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.11;
  for (const { kind, points } of drawings(section(board(two())))) {
    for (const { model, at, dot, tag, lead } of points) {
      assert.ok(tag && lead, `model ${model} has its name and a line to it in a ${kind} drawing`);
      // The name stands over its dot, and the line runs on the dot's centre from the dot's edge to the name's.
      assert.ok(tag.left < at[0] && at[0] < tag.right);
      assert.equal((lead.left + lead.right) / 2, at[0]);
      const [from, to] = tag.top < at[1] ? [tag.bottom, dot.top] : [dot.bottom, tag.top];
      assert.ok(
        near(lead.top, from) && near(lead.bottom, to),
        `the line to model ${model} runs from its dot to its name in a ${kind} drawing`
      );
    }
  }
  // Dots on one spot get their names on opposite sides, each with its own line.
  for (const { points } of drawings(section(board([row('A', 75, 0.5, same), row('B', 75, 0.5, same)])))) {
    const sides = points.map((point) => point.tag && point.lead && point.tag.top < point.at[1]);
    assert.deepEqual([...sides].sort(), [false, true]);
  }
});

test('a label on the axis ends with the drawing when its tick stands at the edge', () => {
  const html = section(board([row('Model A', 75, 0.5, same, 2, 193), row('Model B', 50, 0.02, same, 2, 335)]));
  for (const [, kind, width, , body] of html.matchAll(SVG)) {
    const labels = [
      ...body.matchAll(/<text class="tick" x="([\d.]+)" y="[\d.]+" text-anchor="middle">([^<]+)<\/text>/g),
    ];
    for (const [, x, label] of labels) {
      assert.ok(Number(x) + (label.length * 6.8) / 2 <= Number(width) + 0.05, `${label} ends inside a ${kind} drawing`);
    }
  }
  // The tick for 350 s stands 5 s from the right edge of the drawing against time, and still has its label.
  assert.equal(html.match(/text-anchor="middle">350 s<\/text>/g)?.length, 2);
});

test('an axis has a line to read from whatever the costs and times are', () => {
  // Costs that all lie between two ticks get the tick on either side.
  const between = section(board([row('Model A', 75, 0.03, same), row('Model B', 50, 0.033, same, 2, 300)]));
  assert.deepEqual(tickLabels(between)[0], ['$0.02', '$0.05']);
  // A run of a day has a handful of ticks, not one for every few seconds.
  const long = section(board([row('Model A', 75, 0.03, same, 2, 100), row('Model B', 50, 0.05, same, 2, 90_000)]));
  assert.deepEqual(tickLabels(long)[1], ['0 s', '20000 s', '40000 s', '60000 s', '80000 s', '100000 s']);
  // A dot stays in the drawing when the board's interval does not hold its score.
  const outside = section(board([{ ...row('Model A', 75, 0.5, same), ci95: [10, 20] }, two()[1]]));
  for (const { points, height } of drawings(outside)) {
    for (const { at } of points) assert.ok(at[1] > 20 && at[1] < height - 40);
  }
});

test('a name keeps off the frontier line when it has a place that is clear of it', () => {
  // Model F costs least and scores most, so the line runs level from its dot to the right edge. Model D stands
  // just under the line, third from the left, where a name would go above its dot first.
  const html = section(board([row('F', 75, 0.02, same), row('E', 55, 0.1, same), row('D', 72, 0.5, same)]));
  assertNamesClear(html);
  for (const { kind, line, points } of drawings(html).filter((drawing) => drawing.line.length > 0)) {
    for (const point of points) {
      assert.ok(point.tag, `model ${point.model} has its name in a ${kind} drawing`);
      for (const [index, [x, y]] of line.slice(1).entries()) {
        const [fromX, fromY] = line[index];
        const piece = {
          left: Math.min(x, fromX),
          right: Math.max(x, fromX),
          top: Math.min(y, fromY),
          bottom: Math.max(y, fromY),
        };
        assert.ok(
          apart(point.tag, piece, 2),
          `the name of model ${point.model} is clear of the frontier line in a ${kind} drawing`
        );
      }
    }
  }
});

test('a long name is cut short in the plot, its bracketed ending first, and stays whole in the table', () => {
  const html = section(board([{ ...two()[0], label: 'DeepSeek V4.1 Flash (1214)' }, two()[1]]));
  assert.deepEqual(
    drawings(html).map((drawing) => [drawing.kind, drawing.points[0].name]),
    [
      ['wide', 'DeepSeek V4.1 Flash (1214)'],
      ['narrow', 'DeepSeek V4.1\u2026'],
      ['wide', 'DeepSeek V4.1 Flash (1214)'],
      ['narrow', 'DeepSeek V4.1\u2026'],
    ]
  );
  assert.equal(tableRows(html)[0].name, 'DeepSeek V4.1 Flash (1214)');
});

test('the switch between cost and time changes the plot, its key and the frontier marks in the table', () => {
  const html = section(board(two()));
  // Two radio buttons, cost chosen first. The stylesheet shows what is marked for the chosen one, so no script is
  // needed.
  assert.match(
    html,
    /<div class="m-seg" role="radiogroup" aria-label="What the score is set against"><label><input class="vh" type="radio" name="m-x" value="cost" checked><span>Cost<\/span><\/label><label><input class="vh" type="radio" name="m-x" value="time"><span>Time<\/span><\/label><\/div>/
  );
  assert.match(
    html,
    /<h3><span class="on-cost">Score against cost<\/span><span class="on-time">Score against time<\/span><\/h3>/
  );
  assert.match(
    html,
    /<span class="on-cost">Best score for the cost<\/span><span class="on-time">Best score for the time<\/span>/
  );
  assert.equal(html.match(/<figure class="plot on-(cost|time)">/g)?.length, 2);
  const css = readFileSync(join(repo, 'site/site.css'), 'utf8');
  assert.ok(
    css.includes(
      '#models:has(input[value=time]:checked) .on-cost,#models:not(:has(input[value=time]:checked)) .on-time{display:none}'
    )
  );
  // Against cost both models are on the frontier: B is the cheaper, A scores more. Against time B is on it too,
  // being faster.
  assert.deepEqual(
    tableRows(html).map((entry) => entry.front),
    [
      ['cost', 'time'],
      ['cost', 'time'],
    ]
  );
  // With the same time for both, the model that scores more is alone on the frontier against time.
  const sameTime = two().map((entry) => ({ ...entry, duration_s: { mean: 250, median: 250, p90: 300 } }));
  assert.deepEqual(
    tableRows(section(board(sameTime))).map((entry) => entry.front),
    [['cost', 'time'], ['cost']]
  );
  // The section has its own name for the switch. "seg" is the class of a bar segment in the Setups section.
  assert.doesNotMatch(html, /class="seg[ "]/);
});

test('the table gives each model its score with the interval, its cost and its time', () => {
  const html = section(board(two()));
  assert.deepEqual(
    tableRows(html).map(({ score, interval, cost, time }) => [score, interval, cost, time]),
    [
      ['75%', '65\u201385', '$0.50/site', '300 s/site'],
      ['50%', '40\u201360', '$0.020/site', '200 s/site'],
    ]
  );
  // The heading of the score column names the second line of its cells.
  assert.match(html, /role="columnheader">Sites passed<small>95% interval<\/small><\/span>/);
  // The run scores are one hover or one Tab away, and a screen reader gets the interval in words.
  assert.match(html, /<span class="lb-score" role="cell" tabindex="0" data-tip="Run by run: 75%, 75%"><b>75%<\/b>/);
  assert.match(
    html,
    /<span class="vh">, 95% interval 65 to 85<\/span><span class="vh">\. Run by run: 75%, 75%<\/span>/
  );
});

test('a model without a price still gets its table row, and the plot is drawn only for what two models have', () => {
  const html = section(
    board([
      row('Model A', 75, 0.5, { 'a.com': 2, 'b.com': 1 }),
      row('Model B', 50, null, { 'a.com': 1, 'b.com': 0 }, 2, 300),
    ])
  );
  // One model has a price, so there is no plot against cost and no switch, and the model without one has no cost.
  assert.doesNotMatch(html, /Score against cost|type="radio"|class="m-seg"|on-cost|on-time/);
  assert.match(html, /<h3><span>Score against time<\/span><\/h3>/);
  assert.equal(drawings(html).length, 2);
  // Model A scores more in less time, so it alone is on the frontier of the one plot there is.
  assert.deepEqual(
    tableRows(html).map((entry) => [entry.name, entry.front, entry.cost]),
    [
      ['Model A', ['only'], '$0.50/site'],
      ['Model B', [], 'n/a'],
    ]
  );
  assert.doesNotMatch(html, /undefined|NaN/);

  // With one price and one time there is nothing to plot, and the table takes the width of the card.
  const untimed = section(
    board([
      row('Model A', 75, 0.5, { 'a.com': 2, 'b.com': 1 }),
      { ...row('Model B', 50, null, { 'a.com': 1, 'b.com': 0 }), duration_s: null },
    ])
  );
  assert.match(untimed, /<div class="m-main m-solo">/);
  assert.equal(drawings(untimed).length, 0);
  assert.doesNotMatch(untimed, /class="m-plot"|class="lb-front/);
  assert.equal(tableRows(untimed).length, 2);
  assert.doesNotMatch(untimed, /undefined|NaN/);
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
  assert.match(html, /The share of sites passed in one run, so a single try decides each site\./);
  assert.match(
    html,
    /data-tip="2 of 2 graded runs passed"><b>100%<\/b><small aria-hidden="true">90&ndash;100<\/small>/
  );
  assert.match(html, /Air A: 1 of 1 run passed/);
  assert.match(
    html,
    /<p class="g-sum"><span><b>1<\/b> every model passed<\/span><span><b>1<\/b> split the models<\/span><\/p>/
  );
  assert.match(html, /<\/i>Passed<\/li><li>.*<\/i>Did not pass<\/li><\/ul>/);
  assert.doesNotMatch(html, /averaged over|independent tries|every run|some runs|their runs/);
});

test('a score that does not cover every site goes last, without a rank and out of the findings', () => {
  const partial = { ...row('Model C', 100, 0.1, { 'a.com': 2 }), excluded_harness_errors: 2 };
  const html = section(board([partial, ...two()]));
  // The file lists Model C first. The page lists it last.
  assert.deepEqual(
    tableRows(html).map((entry) => [entry.rank, entry.name, entry.front]),
    [
      ['1', 'Model <A>', ['cost', 'time']],
      ['2', 'Model B', ['cost', 'time']],
      ['\u2013', 'Model C', []],
    ]
  );
  assert.match(html, /<span class="lb-rank" role="cell"><span class="vh">not ranked<\/span>&ndash;<\/span>/);
  assert.match(html, /1 site not graded, so not ranked/);
  assert.match(html, /The scores sit within 25 points of each other\./);
  assert.match(html, /Model C is listed last without a rank: its score does not cover every site\./);
  assert.match(html, /Top score<\/span><strong>.*?<span>Model &lt;A&gt;<\/span>/s);
  // Its dot is hollow in each of the four drawings, and the key says what a hollow dot is.
  assert.equal(html.match(/<g class="pt open" data-m="3"/g)?.length, 4);
  assert.match(html, /<span class="m-key open"><i><\/i>Score does not cover every site<\/span>/);
  assert.match(html, /data-tip="Air B: not graded"><span class="vh">not graded<\/span>/);
  assert.match(html, /Not graded<\/li>/);
  // A site one model has no graded run at is not counted as one that split the models.
  assert.match(
    html,
    /<p class="g-sum"><span><b>1<\/b> every model passed<\/span><span><b>1<\/b> not graded for every model<\/span><\/p>/
  );
  // With no ranked model there is no frontier, so the plot has no line and no key for one.
  const other = {
    ...partial,
    label: 'Model D',
    cost_per_task_usd: 0.3,
    duration_s: { mean: 300, median: 300, p90: 300 },
  };
  const none = section(board([partial, other]));
  assert.equal(drawings(none).length, 4);
  assert.doesNotMatch(none, /class="frontier"|Best score for the|class="lb-front/);
});

test('a vendor with a mark in the repository gets it, and another gets the first letter of its name', () => {
  const html = section(
    board([
      { ...two()[0], vendor: 'Marked' },
      { ...two()[1], vendor: 'Zed <Labs>' },
    ])
  );
  assert.match(html, /<symbol id="v1" viewBox="0 0 24 24"><path d="M2 2h20v20H2z"\/><\/symbol>/);
  assert.match(html, /<symbol id="v2" viewBox="0 0 24 24"><rect [^>]*\/><text [^>]*>Z<\/text><\/symbol>/);
  // The mark stands by the name above the table, in the plot, in the table and in the site grid.
  assert.ok((html.match(/<use href="#v1"/g)?.length ?? 0) >= 4);
  assert.match(html, /<small>Zed &lt;Labs&gt;<\/small>/);
});

test('on the published board every model has its dot in the plot, and no name covers a dot or another name', () => {
  const file = join(repo, 'published/models/board.json');
  if (!existsSync(file)) return;
  const published = JSON.parse(readFileSync(file, 'utf8'));
  const html = section(published);
  const all = drawings(html);
  assert.equal(all.length, 4);
  for (const { points } of all) assert.equal(points.length, published.rows.length);
  assertNamesClear(html);
});

test('names in the plot stay clear of each other and inside the plot, and a name with no free place is left out', () => {
  // Three models on the same cost and score, one next to them and one apart.
  const html = section(
    board([
      row('A', 75, 0.5, same),
      row('B', 75, 0.5, same),
      row('C', 75, 0.5, same),
      row('D', 75, 0.52, same),
      row('E', 50, 0.02, same, 2, 120),
    ])
  );
  assertNamesClear(html);
  for (const { points } of drawings(html)) {
    assert.equal(points.length, 5);
    // Two names fit by three dots on one spot, above and below. The third has no place its line could reach.
    assert.ok(points.filter((point) => point.tag).length >= 3);
    assert.ok(points.find((point) => point.model === 5)?.tag, 'the model that stands apart has its name');
  }
  // The search for places stops after a fixed number of steps, so a crowded board still builds at once.
  const crowd = Array.from({ length: 14 }, (_, index) =>
    row(`Model ${index + 1}`, 60 + (index % 5) * 3, 0.05 + (index % 7) * 0.03, same, 2, 150 + (index % 4) * 20)
  );
  const started = performance.now();
  const crowded = section(board(crowd));
  assert.ok(performance.now() - started < 5000);
  assertNamesClear(crowded);
  // Most of a crowd still gets its name, more of it where the drawing is wide.
  for (const { kind, points } of drawings(crowded)) {
    const named = points.filter((point) => point.tag).length;
    assert.ok(named >= (kind === 'wide' ? 10 : 6), `a ${kind} drawing names most of a crowd`);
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
  assert.throws(() => section({ ...board(two()), tasks: ['a.com', 'b.com', 'a.com'] }), /a site is listed twice/);
  assert.throws(
    () => section(board([{ ...first, first_run_at: 'yesterday' }, second])),
    /first run of "Model <A>" is not a date/
  );
  // A number the page draws as a length has to lie where a length can.
  assert.throws(
    () => section(board([{ ...first, score: 120 }, second])),
    /score of "Model <A>" is 120, which is above 100/
  );
  assert.throws(
    () => section(board([{ ...first, ci95: [80, 70] }, second])),
    /interval of "Model <A>" is 80, which is above 70/
  );
  assert.throws(
    () => section(board([{ ...first, cost_per_task_usd: -1 }, second])),
    /cost of "Model <A>" is -1, which is below 0/
  );
  assert.throws(
    () => section(board([{ ...first, per_task: { ...first.per_task, 'a.com': { graded: 2, passed: 3 } } }, second])),
    /passed runs at a\.com of "Model <A>" is 3, which is above 2/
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
  assert.match(local, /through the same local Chromium\./);
  assert.doesNotMatch(local, /Anchor session|session settings are in/);
  // An Anchor setup this repository has no settings file for is named without one.
  const other = section(board(two().map((entry) => ({ ...entry, browser: 'anchor-custom' }))));
  assert.match(other, /through the same Anchor browser session\./);
  assert.doesNotMatch(other, /session settings are in/);
  // A browser the page has no words for is the same browser, whatever it is called.
  const unnamed = section(board(two().map((entry) => ({ ...entry, browser: 'constructor' }))));
  assert.match(unnamed, /through the same browser\./);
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
  assert.match(
    html,
    /<p class="eyebrow"><span>3 models<\/span><span>2 sites<\/span><span>2 runs per site<\/span><span>21 December 2026 to 22 December 2026<\/span><\/p>/
  );
  assert.match(html, /through the same Anchor session on Mac hardware\./);
  assert.match(html, /<code>configs\/anchor\/mac\.json<\/code>/);
  assert.match(html, /model-c is listed last without a rank/);
  assert.match(html, /1 site not graded, so not ranked/);
  assert.deepEqual(
    tableRows(html).map((entry) => [entry.rank, entry.name]),
    [
      ['1', 'model-a'],
      ['2', 'model-b'],
      ['\u2013', 'model-c'],
    ]
  );
  assert.doesNotMatch(html, /undefined|NaN|null/);
});

test('the page builds, its filters reach the rows of the table of runs, and the Models section shows when a board is published', () => {
  const dist = mkdtempSync(join(tmpdir(), 'travelbench-site-'));
  try {
    writeLiveSite(dist);
    const page = readFileSync(join(dist, 'index.html'), 'utf8');
    const published = existsSync(join(repo, 'published/models/board.json'));
    assert.equal(page.includes('<section id="models"'), published);
    assert.equal(page.includes('<a href="#models">Models</a>'), published);
    assert.equal(page.includes('Every run row of the browser results is in the repository'), published);
    assert.doesNotMatch(page.split('<section id="models"')[1]?.split('</section>')[0] ?? '', /undefined|NaN|null/);
    // The sections stand in the order the nav lists them, with the models right after the setups.
    const order = [...page.matchAll(/<section id="(\w+)"/g)].map(([, id]) => id);
    const nav = [...(page.match(/<nav aria-label="Sections">(.*?)<\/nav>/s)?.[1] ?? '').matchAll(/href="#(\w+)"/g)];
    assert.deepEqual(
      nav.map(([, id]) => id),
      order.filter((id) => id !== 'door')
    );
    assert.deepEqual(
      order.slice(0, published ? 3 : 2),
      published ? ['setups', 'models', 'sites'] : ['setups', 'sites']
    );
    // Every row of the table of runs says how its site ended, which is what the filters above it go by. The
    // script finds those rows by that, whatever the section is called.
    const runs = page.split('<table class="runs">')[1].split('</table>')[0];
    const rows = runs.match(/<tr data-ending="(finished|agent|signin|blocked)">/g) ?? [];
    assert.equal(rows.length, (runs.match(/<tr[ >]/g)?.length ?? 0) - 1);
    const pressed = [
      ...page.matchAll(/<button type="button" data-tag="(\w+)" aria-pressed="(true|false)">[^<]+<span>(\d+)<\/span>/g),
    ];
    assert.equal(Number(pressed[0][3]), rows.length);
    for (const [, tag, , count] of pressed.slice(1)) {
      assert.equal(rows.filter((found) => found.includes(`"${tag}"`)).length, Number(count));
    }
    assert.ok(
      readFileSync(join(dist, 'site.js'), 'utf8').includes("document.querySelectorAll('tbody tr[data-ending]')")
    );
    // The letters over the setup squares are spelled out where the table starts, not under its last row.
    assert.match(
      page,
      /<span class="strip-key"> The (two|three) squares show how [^<]*Mac hardware \(M\)\.[^<]*<\/span>/
    );
    // The table of start pages keeps its own columns, so its rows are not folded like the rows of runs.
    assert.match(page, /<table class="doors">/);
    assert.doesNotMatch(page.split('<table class="doors">')[1]?.split('</table>')[0] ?? '', /data-ending/);
    // Its summary keeps each setup's name as it is written elsewhere, with how many pages it tried.
    assert.match(page, /with no agent\. Proxy with extra stealth opened \d+ of \d+, Mac hardware opened \d+ of \d+\./);
    // The public build has no ffprobe. It takes each recording's length from the kept file, matched by the
    // file's size, so a recording added or replaced without a rebuilt file is caught here.
    const kept = JSON.parse(readFileSync(join(repo, 'site/recording-durations.json'), 'utf8'));
    const recordings = readdirSync(join(dist, 'recordings'));
    for (const file of recordings) {
      assert.equal(
        kept[file]?.bytes,
        statSync(join(dist, 'recordings', file)).size,
        `${file} has no kept length: run "pnpm run build" where ffprobe is installed and commit site/recording-durations.json`
      );
    }
    // Every recording shows its length and names a time late in the run for its preview. One whose picture is the
    // run's last screenshot names no start time in the clip's address, which would swap that picture for a frame.
    assert.equal(page.match(/<span class="ev-time">\d+:\d\d<\/span>/g)?.length, recordings.length);
    const videos = [...page.matchAll(/<video [^>]*>/g)].map(([tag]) => tag);
    assert.equal(videos.length, recordings.length);
    for (const tag of videos) {
      if (tag.includes(' poster="')) assert.match(tag, / data-src="recordings\/[\w-]+\.mp4" data-start="[1-9]\d*"/);
      else assert.match(tag, / data-src="recordings\/[\w-]+\.mp4#t=[1-9]\d*"/);
    }
    assert.ok(readFileSync(join(dist, 'site.js'), 'utf8').includes('video.dataset.start'));
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
