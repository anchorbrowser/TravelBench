import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readmeGrid, readmeResults, socialCard, writeLiveSite } from '../site/live.js';

const repo = join(import.meta.dirname, '..');
const read = (file: string) => readFileSync(join(repo, file), 'utf8');
const STAGES = ['results', 'flight', 'traveller', 'details', 'payment'];
// The files of run rows, in the order the page lists the setups. The one without Anchor is there once it is published.
const SETUPS = ['runs-anchor-best.jsonl', 'runs-anchor-mac.jsonl', 'runs-anchor-stealth.jsonl', 'runs-local.jsonl'];

type Row = { task_id: string; outcome: string; furthest_stage: string | null; pass: boolean };
/** The published runs of one setup, by site, without the runs where the harness failed. */
function graded(runs: string): Record<string, Row[]> {
  const file = join(repo, 'published/live', runs);
  const bySite: Record<string, Row[]> = {};
  if (!existsSync(file)) return bySite;
  for (const line of readFileSync(file, 'utf8').trim().split('\n')) {
    const row = JSON.parse(line) as Row;
    bySite[row.task_id] ??= [];
    if (row.outcome !== 'harness_error') bySite[row.task_id].push(row);
  }
  return bySite;
}

test('a shared link to the page shows the card of the published runs', () => {
  const dist = mkdtempSync(join(tmpdir(), 'travelbench-card-'));
  try {
    writeLiveSite(dist);
    const page = readFileSync(join(dist, 'index.html'), 'utf8');
    const meta = (key: string) => page.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`))?.[1];
    assert.equal(meta('og:image'), 'https://travel.assistantanalysis.com/og.png');
    assert.equal(meta('twitter:image'), meta('og:image'));
    assert.equal(meta('twitter:card'), 'summary_large_image');
    assert.match(
      meta('og:image:alt') ?? '',
      /^Bars for each browser setup: Anchor got the agent in at \d+ of \d+ sites\.$/
    );
    // The picture is in the build, in the size the page states: a PNG says its width and height after its header.
    const picture = readFileSync(join(dist, 'og.png'));
    assert.equal(picture.subarray(1, 4).toString('latin1'), 'PNG');
    assert.equal(String(picture.readUInt32BE(16)), meta('og:image:width'));
    assert.equal(String(picture.readUInt32BE(20)), meta('og:image:height'));
    assert.deepEqual([picture.readUInt32BE(16), picture.readUInt32BE(20)], [1200, 630]);
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
  // The picture is taken of site/og.html, so that file tells whether the picture has the published numbers.
  assert.equal(
    read('site/og.html'),
    socialCard(),
    'the social card is behind the published runs: run "pnpm run og" and commit site/og.html and site/og.png'
  );
  // One bar per setup with runs, and each bar's parts add up to the sites.
  const card = socialCard();
  const sites = Object.keys(graded(SETUPS[0])).length;
  const bars = [...card.matchAll(/<div class="bar">(.*?)<\/div>/g)].map(([, bar]) => bar);
  assert.equal(bars.length, SETUPS.filter((setup) => Object.keys(graded(setup)).length).length);
  for (const bar of bars) {
    const parts = [...bar.matchAll(/style="flex:(\d+)">(\d+)</g)];
    assert.ok(parts.every(([, flex, shown]) => flex === shown));
    assert.equal(
      parts.reduce((sum, [, flex]) => sum + Number(flex), 0),
      sites
    );
  }
});

test('the results block of the README and the grid under it are what the published runs give', () => {
  const hint = 'the README is behind the published runs: run "pnpm run readme:results" and commit what it wrote';
  const block = read('README.md').split('<!-- results:begin -->\n')[1].split('\n<!-- results:end -->')[0];
  assert.equal(block, readmeResults(), hint);
  for (const theme of ['light', 'dark'] as const) {
    assert.equal(read(`assets/results-${theme}.svg`), readmeGrid(theme), hint);
  }
  // The picture and the words beside it say the same thing about it.
  const grid = readmeGrid('light');
  const label = grid.match(/aria-label="([^"]*)"/)?.[1];
  assert.ok(label && block.includes(`<img alt="${label}" src="assets/results-light.svg"`));

  // One tile per site, one row of five bars per setup with runs. A row fills one bar for each stage up to the
  // furthest that a graded run reached, counted here from the run rows and not from the page's own summary.
  const sets = SETUPS.map((setup) => graded(setup)).filter((set) => Object.keys(set).length);
  const sites = Object.keys(sets[0]);
  const tiles = grid.split('<g>').slice(1);
  assert.equal(tiles.length, sites.length);
  const bars = (svg: string) => [...svg.matchAll(/<rect [^>]*width="22" height="7"[^>]*fill="([^"]+)"/g)];
  let reached = 0;
  for (const set of sets) {
    for (const site of sites) {
      reached += Math.max(-1, ...set[site].map((row) => STAGES.indexOf(row.furthest_stage ?? ''))) + 1;
    }
  }
  const drawn = tiles.flatMap((tile) => bars(tile.split('</g>')[0]));
  assert.equal(drawn.length, sites.length * sets.length * STAGES.length);
  assert.equal(drawn.filter(([, fill]) => fill !== 'none').length, reached);
  // A site that finished on a setup has its row in the colour of the key's first entry, and no other row has it.
  const finished = sets.reduce(
    (sum, set) =>
      sum +
      sites.filter((site) => set[site].length && set[site].filter((row) => row.pass).length * 2 > set[site].length)
        .length,
    0
  );
  const key = bars(grid.split('</g>').at(-1) ?? '').map(([, fill]) => fill);
  assert.equal(key.length, 4);
  assert.equal(new Set(key).size, 4);
  const rows = tiles.flatMap((tile) => {
    const fills = bars(tile.split('</g>')[0]).map(([, fill]) => fill);
    return Array.from({ length: sets.length }, (_, at) => fills.slice(at * STAGES.length, (at + 1) * STAGES.length));
  });
  assert.equal(rows.filter((row) => row.includes(key[0])).length, finished);
});

test('every picture the README shows is in the repository', () => {
  const readme = read('README.md');
  const shown = [...readme.matchAll(/(?:src|srcset)="([^"]+)"/g)]
    .map(([, source]) => source)
    .filter((source) => !source.startsWith('https://'));
  assert.ok(shown.includes('assets/banner.png'));
  assert.ok(shown.length >= 7);
  for (const source of shown) assert.ok(existsSync(join(repo, source)), `${source} is missing`);
  // Each drawing has a light and a dark copy, and GitHub picks by the reader's theme.
  for (const source of shown.filter((file) => file.endsWith('-dark.svg'))) {
    assert.ok(shown.includes(source.replace('-dark.svg', '-light.svg')));
  }
});
