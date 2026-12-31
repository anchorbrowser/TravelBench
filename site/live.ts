/**
 * The public results page for the live track, built from published/live/ only. Ported from Commerce Bench's page.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { RunRecord } from '../src/live/run.js';
import type { LiveTask } from '../src/live/tasks.js';
import { day, modelsSection, readmeModels } from './models.js';

type Run = RunRecord & { shot: string | null };
type Ending = 'finished' | 'agent' | 'signin' | 'blocked';
type Cell = { runs: Run[]; graded: number; passes: number; reached: number; ending: Ending };
type Index = {
  date: string;
  sites: string[];
  all_runs: {
    rows: number;
    published: number;
    guard_breaches: number;
    false_completions: number;
    cards_entered: number;
    bookings: number;
  };
  recordings: Record<string, { file: string; run_id: string; setup: string }>;
};
type FrontDoor = { site: string; setup: string; result: string };

const here = import.meta.dirname;
const repo = join(here, '..');
const published = join(repo, 'published', 'live');
// The public build runs where ffprobe is not installed, so each recording's length is kept here, with the
// size of the file it was read from. A kept length is used only for a file of that size.
const lengthsFile = join(here, 'recording-durations.json');
const SITE_URL = 'https://travel.assistantanalysis.com';
const REPO_URL = 'https://github.com/anchorbrowser/TravelBench';
// The model board is published apart from the browser results. The page and the README have nothing on it until it is.
const MODELS_FOLDER = 'published/models';
function modelBoard(): unknown {
  const file = join(repo, MODELS_FOLDER, 'board.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${MODELS_FOLDER}/board.json is not valid JSON: ${(error as Error).message}`);
  }
}
/** An Anchor setup is named after its session settings file. This says what is in the ones this repository has. */
function sessionConfig(setup: string) {
  const path = `configs/anchor/${basename(setup.replace(/^anchor-/, ''))}.json`;
  if (!setup.startsWith('anchor-') || !existsSync(join(repo, path))) return null;
  const settings = JSON.parse(readFileSync(join(repo, path), 'utf8')) as { session?: { hardware?: string } };
  return { path, hardware: settings.session?.hardware ?? null };
}

const esc = (value: unknown) =>
  String(value).replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char);
const readRuns = (file: string): Run[] => {
  const full = join(published, file);
  if (!existsSync(full)) return [];
  const text = readFileSync(full, 'utf8').trim();
  return text ? text.split('\n').map((line) => JSON.parse(line) as Run) : [];
};
const readJson = <T>(file: string): T => JSON.parse(readFileSync(join(published, file), 'utf8')) as T;

const STAGES = ['results', 'flight', 'traveller', 'details', 'payment'];
const STAGE_NAMES = ['Flight results', 'Flight chosen', 'Traveller form', 'Details accepted', 'Payment page'];
const rank = (stage: string | null) => (stage ? STAGES.indexOf(stage) : -1);
const isWall = (outcome: string) => outcome.startsWith('bot_detected') || outcome === 'captcha_required';
const isPolicy = (outcome: string) => outcome === 'login_required' || outcome === 'id_required';

const SETUPS = [
  { id: 'best', file: 'runs-anchor-best.jsonl', name: 'Anchor, best setup per site', short: 'Best' },
  { id: 'mac', file: 'runs-anchor-mac.jsonl', name: 'Anchor on Mac hardware', short: 'Mac' },
  { id: 'stealth', file: 'runs-anchor-stealth.jsonl', name: 'Anchor, proxy with extra stealth', short: 'Stealth' },
  { id: 'local', file: 'runs-local.jsonl', name: 'Chromium without Anchor', short: 'Local' },
] as const;
type Setup = (typeof SETUPS)[number];
type SetupId = Setup['id'];
const SETUP_LABEL: Record<string, string> = {
  'anchor-stealth': 'Proxy with extra stealth',
  'anchor-mac': 'Mac hardware',
};
const ENDINGS: Record<Ending, { label: string; long: string; who: string; icon: string }> = {
  finished: {
    label: 'Finished',
    long: 'Finished: reached the payment page',
    who: '',
    icon: '<path d="M2.5 6.4 5 8.8 9.6 3.4"/>',
  },
  agent: {
    label: 'Agent stalled',
    long: 'Got in, agent stalled',
    who: 'agent\u2019s job',
    icon: '<path d="M4.2 3v6M7.8 3v6"/>',
  },
  signin: {
    label: 'Site rule',
    long: 'Got in, site wants an account or an ID',
    who: 'site policy',
    icon: '<circle cx="6" cy="4.3" r="1.9"/><path d="M2.6 10c.4-1.9 1.7-2.9 3.4-2.9s3 1 3.4 2.9"/>',
  },
  blocked: {
    label: 'Turned away',
    long: 'Turned away by a bot wall or an error',
    who: '',
    icon: '<path d="M3.2 3.2l5.6 5.6M8.8 3.2 3.2 8.8"/>',
  },
};
const ORDER: Ending[] = ['finished', 'agent', 'signin', 'blocked'];
const INSIDE: Ending[] = ['finished', 'agent', 'signin'];
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const shortName = (ending: Ending) => capitalize(ENDINGS[ending].long.replace('Got in, ', ''));
const icon = (ending: Ending) =>
  `<svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ENDINGS[ending].icon}</svg>`;

function summarize(runs: Run[]): Record<string, Cell> {
  const cells: Record<string, Run[]> = {};
  for (const run of runs) {
    cells[run.task_id] ??= [];
    cells[run.task_id].push(run);
  }
  return Object.fromEntries(
    Object.entries(cells).map(([site, own]) => {
      const graded = own.filter((run) => run.outcome !== 'harness_error');
      const passes = graded.filter((run) => run.pass).length;
      const reached = Math.max(-1, ...graded.map((run) => rank(run.furthest_stage)));
      const passed = graded.length > 0 && passes * 2 > graded.length;
      const policy = graded.length > 0 && graded.filter((run) => isPolicy(run.outcome)).length * 2 >= graded.length;
      // A wall or error page counts at any stage: a CAPTCHA after the flight list still stops the run.
      const walled = graded.filter(
        (run) => isWall(run.outcome) || run.outcome === 'site_error' || run.outcome === 'network_error'
      );
      // Turned away means the site stopped the browser. A run that never got past the search with no wall or error
      // in the way is the agent's stall, not the browser's.
      const turnedAway = walled.length * 2 > graded.length;
      let ending: Ending = 'agent';
      if (passed) ending = 'finished';
      else if (policy) ending = 'signin';
      else if (turnedAway) ending = 'blocked';
      return [site, { runs: own, graded: graded.length, passes, reached, ending }];
    })
  );
}

function stepState(cell: Cell, step: number): string {
  if (step <= cell.reached) return cell.ending === 'finished' ? 'done' : 'part';
  if (step === 0 && cell.ending === 'blocked') return 'shut';
  return 'off';
}

function dotKind(run: Run): string {
  if (run.pass) return 'pass';
  return run.outcome === 'harness_error' ? 'void' : 'fail';
}

const WALLS: Record<string, string> = {
  datadome: 'DataDome',
  perimeterx: 'PerimeterX',
  cloudflare: 'Cloudflare',
  imperva: 'Imperva',
  edge_deny: 'an edge block',
  generic: 'a bot wall',
  akamai: 'Akamai',
  kasada: 'Kasada',
  aws_waf: 'AWS WAF',
  fastly: 'Fastly',
};
function plain(outcome: string): string {
  if (outcome === 'pass') return 'passed';
  if (outcome === 'harness_error') return 'browser stopped answering, not graded';
  if (outcome.startsWith('bot_detected')) return `stopped by ${WALLS[outcome.split(':')[1]] ?? 'a bot wall'}`;
  if (outcome === 'captcha_required') return 'stopped by a CAPTCHA';
  if (outcome === 'login_required') return 'sign-in required';
  if (outcome === 'id_required') return 'government ID required before payment';
  if (outcome === 'site_error') return 'site served an error page';
  if (outcome === 'network_error') return 'page did not load (connection failed)';
  if (outcome === 'no_flights') return 'site showed no flights';
  if (outcome.startsWith('stuck_at_')) {
    const stage = outcome.slice('stuck_at_'.length);
    return `stalled at ${stage === 'start' ? 'the start page' : STAGE_NAMES[rank(stage)].toLowerCase()}`;
  }
  return outcome.replaceAll('_', ' ');
}
function reason(cell: Cell): string {
  if (cell.ending === 'finished') return `${cell.passes} of ${cell.graded} runs passed`;
  const counts: Record<string, number> = {};
  for (const run of cell.runs) {
    if (run.pass || run.outcome === 'harness_error') continue;
    const text = plain(run.outcome);
    counts[text] = (counts[text] ?? 0) + 1;
  }
  const entries = Object.entries(counts);
  const stalls = entries.filter(([text]) => !text.startsWith('stopped by'));
  const top = (cell.ending === 'agent' && stalls.length ? stalls : entries).sort((a, b) => b[1] - a[1])[0];
  return capitalize(top ? top[0] : 'no graded run');
}

/** Everything the page and the README block show, computed from published/live/ only. */
export function liveModel() {
  const tasks: Record<string, LiveTask> = Object.fromEntries(
    readdirSync(join(repo, 'tasks'))
      .filter((file) => file.endsWith('.json'))
      .map((file) => {
        const task = JSON.parse(readFileSync(join(repo, 'tasks', file), 'utf8')) as LiveTask;
        return [task.id, task];
      })
  );
  const index = readJson<Index>('index.json');
  const picks = readJson<{ sites: Record<string, { setup: string }> }>('best-setup.json').sites;
  const frontDoor = readJson<FrontDoor[]>('front-door.json');
  const sets = Object.fromEntries(SETUPS.map((setup) => [setup.id, summarize(readRuns(setup.file))])) as Record<
    SetupId,
    Record<string, Cell>
  >;
  const sites = Object.keys(sets.best).sort((a, b) => {
    const [x, y] = [sets.best[a], sets.best[b]];
    return (
      ORDER.indexOf(x.ending) - ORDER.indexOf(y.ending) ||
      y.passes - x.passes ||
      y.reached - x.reached ||
      a.localeCompare(b)
    );
  });
  const tally = (id: SetupId) =>
    Object.fromEntries(
      ORDER.map((ending) => [
        ending,
        Object.keys(sets[id])
          .filter((site) => sets[id][site].ending === ending)
          .sort(),
      ])
    ) as Record<Ending, string[]>;
  const gotIn = (counts: Record<Ending, string[]>) => INSIDE.flatMap((ending) => counts[ending]);
  // The setups with published runs, in the order every table and picture lists them.
  const setups = SETUPS.filter((setup) => Object.keys(sets[setup.id]).length);
  const best = tally('best');
  const local = tally('local');
  const inBest = gotIn(best);
  const inLocal = gotIn(local);
  const rescued = inBest.filter((site) => local.blocked.includes(site));
  // The page compares with Chromium without Anchor only when that baseline was published.
  const hasLocal = Object.keys(sets.local).length > 0;
  const date = day(`${index.date}T00:00:00Z`);
  const name = (site: string) => tasks[site]?.name ?? site;
  const route = (site: string) => (tasks[site] ? `${tasks[site].trip.from} → ${tasks[site].trip.to}` : '');
  return {
    tasks,
    index,
    picks,
    frontDoor,
    sets,
    setups,
    sites,
    tally,
    gotIn,
    best,
    local,
    inBest,
    inLocal,
    rescued,
    hasLocal,
    date,
    name,
    route,
  };
}

/** Builds the page into `dist`. With `keepLengths`, the recording lengths this build read are kept for the public build. */
export function writeLiveSite(dist: string, { keepLengths = false } = {}) {
  const {
    tasks,
    index,
    picks,
    frontDoor,
    sets,
    setups,
    sites,
    tally,
    gotIn,
    best,
    inBest,
    inLocal,
    rescued,
    hasLocal,
    date,
    name,
    route,
  } = liveModel();

  const logo = (site: string, size = 20) =>
    existsSync(join(here, 'logos', `${site}.png`))
      ? `<img class="logo" src="logos/${site}.png" alt="" width="${size}" height="${size}" loading="lazy">`
      : `<span class="logo ph" style="width:${size}px;height:${size}px" aria-hidden="true">${esc(name(site)[0])}</span>`;
  const logoRow = (list: string[]) =>
    `<ul class="logos">${list.map((site) => `<li data-tip="${esc(name(site))}">${logo(site, 24)}<span class="vh">${esc(name(site))}</span></li>`).join('')}</ul>`;

  const receipt = () => {
    const line = (ending: Ending, sub: boolean) =>
      `<div class="r-line${sub ? ' r-sub' : ''}"><span><i class="sw ${ending}"></i>${shortName(ending)}</span><b>${best[ending].length}</b></div>`;
    let seed = 11;
    const bars = Array.from({ length: 46 }, () => {
      seed = (seed * 73 + 19) % 101;
      return `<i style="width:${1 + (seed % 3)}px;margin-right:${1 + ((seed >> 2) % 3)}px"></i>`;
    }).join('');
    return `<aside class="receipt" aria-label="Summary of the run, set as a boarding pass stub">
  <div class="r-head"><strong>TravelBench</strong><span>${date}</span></div>
  <div class="r-rule"></div>
  <div class="r-line"><span>Sites visited</span><b>${sites.length}</b></div>
  <div class="r-line"><span>Travel agents</span><b>1</b></div>
  <div class="r-rule"></div>
  <div class="r-line r-strong"><span>Got past the site's defences</span><b>${inBest.length}</b></div>
  ${INSIDE.map((ending) => line(ending, true)).join('')}${line('blocked', false)}
  <div class="r-rule"></div>
  <div class="r-line"><span>Runs recorded</span><b>${index.all_runs.rows}</b></div>
  <div class="r-line"><span>Cards entered</span><b>${index.all_runs.cards_entered}</b></div>
  <div class="r-line"><span>Flights booked</span><b>${index.all_runs.bookings}</b></div>
  <div class="r-rule"></div>
  <div class="r-total"><span>Finished</span><b>${best.finished.length} of ${sites.length}</b></div>
  <div class="r-bars" aria-hidden="true">${bars}</div>
  <p class="r-foot">Nothing was booked. Every run stops at the payment page.</p>
</aside>`;
  };

  const setupBars = () => {
    const rows = setups
      .map((setup) => {
        const { id } = setup;
        const counts = tally(id);
        const total = Object.keys(sets[id]).length;
        const inside = gotIn(counts).length;
        const seg = (ending: Ending) => {
          const list = counts[ending];
          if (!list.length) return '';
          const who = ENDINGS[ending].who ? ` (${ENDINGS[ending].who})` : '';
          return `<span class="seg ${ending}" style="flex:${list.length}" tabindex="0" data-tip="${esc(`${ENDINGS[ending].long}${who}: ${list.length}`)}" data-list="${esc(list.map(name).join(', '))}"><b>${list.length}</b></span>`;
        };
        const label = `Got in ${inside} of ${total}. ${ORDER.map((ending) => `${ENDINGS[ending].long} ${counts[ending].length}`).join(', ')}`;
        const callout =
          id === 'best' && inLocal.length
            ? `<span class="callout">${inside}/${total} in, ${inLocal.length}/${total} without Anchor</span>`
            : '';
        return `<div class="bar-row${id === 'best' ? ' lead' : ''}"><div class="bar-name">${esc(setup.name)}${callout}</div><div class="bar-in"><b>${inside}</b><span>of ${total} got in</span></div><div class="bar" role="img" aria-label="${esc(label)}">${inside ? `<span class="in" style="flex:${inside}"><i class="in-rail"></i><span class="in-segs">${INSIDE.map(seg).join('')}</span></span>` : ''}${seg('blocked')}</div></div>`;
      })
      .join('');
    const legend = ORDER.map(
      (ending) =>
        `<li><i class="sw ${ending}"></i>${shortName(ending)}${ENDINGS[ending].who ? `<em>${ENDINGS[ending].who}</em>` : ''}</li>`
    ).join('');
    return `<ul class="legend"><li><i class="sw rail"></i>Got in</li>${legend}</ul><div class="bars">${rows}</div>`;
  };

  const track = (cell: Cell) => {
    const steps = STAGES.map(
      (_, i) =>
        `<i class="${stepState(cell, i)}" data-tip="${esc(`${STAGE_NAMES[i]}: ${i <= cell.reached ? 'reached' : 'not reached'}`)}"></i>`
    ).join('');
    const where =
      cell.reached < 0 ? 'Did not reach a flight list' : `Furthest: ${STAGE_NAMES[cell.reached].toLowerCase()}`;
    return `<div class="track" role="img" aria-label="${esc(where)}">${steps}</div><span class="where">${where}</span>`;
  };

  const siteRows = () =>
    sites
      .map((site) => {
        const cell = sets.best[site];
        const dots = cell.runs
          .map((run) => {
            const kind = dotKind(run);
            const tip = `Run ${run.attempt}: ${plain(run.outcome)}`;
            return run.shot
              ? `<a class="dot ${kind}" href="shots/${esc(run.shot)}" data-tip="${esc(`${tip}. Open the last screenshot`)}"></a>`
              : `<i class="dot ${kind}" data-tip="${esc(tip)}"></i>`;
          })
          .join('');
        const strip = ((hasLocal ? ['local', 'stealth', 'mac'] : ['stealth', 'mac']) as SetupId[])
          .map((id) => {
            const other = sets[id][site];
            const setup = SETUPS.find((entry) => entry.id === id);
            if (!other) return `<i class="cell none" data-tip="${esc(`${setup?.short}: not run`)}"></i>`;
            return `<i class="cell ${other.ending}" data-tip="${esc(`${setup?.short}: ${ENDINGS[other.ending].label.toLowerCase()}, ${other.passes} of ${other.graded} passed`)}"></i>`;
          })
          .join('');
        const kind = tasks[site]?.kind === 'metasearch' ? 'search only' : (tasks[site]?.kind ?? '');
        // A narrow table has no column for the setup, so there it stands under the site's name, after the route.
        const setup = esc(SETUP_LABEL[picks[site]?.setup] ?? picks[site]?.setup ?? '');
        return `<tr data-ending="${cell.ending}">
  <th scope="row"><span class="store">${logo(site)}<span><strong>${esc(name(site))}</strong><small class="s-cat">${esc(route(site))} · ${esc(kind)}</small><small class="s-setup">${esc(route(site))} · ${setup}</small></span></span></th>
  <td class="c-setup">${setup}</td>
  <td class="c-track">${track(cell)}</td>
  <td class="c-runs"><span class="dots">${dots}</span><span class="num">${cell.passes}/${cell.graded}</span></td>
  <td class="c-strip"><span class="strip">${strip}</span></td>
  <td class="c-end"><span class="chip ${cell.ending}">${icon(cell.ending)}${ENDINGS[cell.ending].label}</span><small>${esc(reason(cell))}</small></td>
</tr>`;
      })
      .join('\n');

  const filters = () => {
    const buttons: [string, string, number][] = [
      ['all', 'All sites', sites.length],
      ...ORDER.map((ending): [string, string, number] => [ending, ENDINGS[ending].label, best[ending].length]),
    ];
    return `<div class="filters" role="group" aria-label="Filter sites by result">${buttons.map(([tag, label, count], i) => `<button type="button" data-tag="${tag}" aria-pressed="${i === 0}">${label}<span>${count}</span></button>`).join('')}</div>`;
  };

  const probe = (file: string) => {
    try {
      const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], {
        encoding: 'utf8',
      });
      return Math.round(Number(out.trim())) || 0;
    } catch {
      return 0;
    }
  };
  const kept = ((): Record<string, { bytes?: unknown; seconds?: unknown }> => {
    try {
      return JSON.parse(readFileSync(lengthsFile, 'utf8')) ?? {};
    } catch {
      // A missing or unreadable file keeps no lengths. A build with ffprobe writes it again.
      return {};
    }
  })();
  const lengthOf = (file: string) => {
    const full = join(published, 'recordings', file);
    const bytes = statSync(full).size;
    const was = kept[file];
    const known =
      was?.bytes === bytes && Number.isInteger(was.seconds) && Number(was.seconds) > 0 ? Number(was.seconds) : 0;
    const length = probe(full) || known;
    if (!length)
      throw new Error(
        `No length for the recording ${file}: ffprobe gave none (it is not installed here, or it could not read the file), and site/recording-durations.json has no length for a file of this size. Run "pnpm run build" where ffprobe is installed and commit site/recording-durations.json.`
      );
    return { bytes, length };
  };
  const clock = (value: number) => `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  const clips = Object.entries(index.recordings)
    .filter(([site]) => sets.best[site])
    .map(([site, clip]) => ({
      site,
      ...clip,
      cell: sets.best[site],
      ...lengthOf(clip.file),
    }))
    .sort((a, b) => sites.indexOf(a.site) - sites.indexOf(b.site));
  if (keepLengths) {
    const byFile = [...clips].sort((a, b) => (a.file < b.file ? -1 : 1));
    const text = `${JSON.stringify(Object.fromEntries(byFile.map((clip) => [clip.file, { bytes: clip.bytes, seconds: clip.length }])), null, 2)}\n`;
    if (!existsSync(lengthsFile) || readFileSync(lengthsFile, 'utf8') !== text) writeFileSync(lengthsFile, text);
  }
  const recordings = () =>
    clips
      .map((item) => {
        // The run's last screenshot is the card's picture, so the card shows where the run ended. A start time in
        // the clip's address would swap that picture for a frame as soon as the clip loads. So the page script
        // gets the time instead, and starts the preview there. A clip with no screenshot keeps the frame.
        const shot = existsSync(join(published, 'shots', `${item.run_id}.jpg`));
        const late = Math.round(item.length * 0.86);
        const source = shot
          ? ` poster="shots/${esc(item.run_id)}.jpg" data-src="recordings/${esc(item.file)}" data-start="${late}"`
          : ` data-src="recordings/${esc(item.file)}#t=${late}"`;
        return `<figure class="ev">
  <div class="ev-media"><video muted playsinline preload="none"${source}></video>
    <button type="button" class="ev-play" aria-label="Play the ${esc(name(item.site))} recording with controls"><span class="ev-disc"><svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M6 3.9v12.2a.8.8 0 0 0 1.2.7l10-6.1a.8.8 0 0 0 0-1.4l-10-6.1A.8.8 0 0 0 6 3.9Z"/></svg></span><span class="ev-time">${clock(item.length)}</span></button><i class="ev-bar" aria-hidden="true"></i></div>
  <figcaption><div class="ev-site">${logo(item.site)}<strong>${esc(name(item.site))}</strong></div><small>${esc(route(item.site))}, ${esc(SETUP_LABEL[item.setup] ?? item.setup)}, ${item.cell.passes} of ${item.cell.graded} runs passed</small></figcaption>
</figure>`;
      })
      .join('\n');

  const explain = (key: string, list: string[] = []) => {
    // A sign-in site where Anchor could not create the account says so in its task notes.
    const stuckSignUp = list.map((site) => tasks[site]).find((task) => task?.sign_in && task.notes);
    if (key.startsWith('Sign-in') && stuckSignUp)
      return { who: 'Anchor stuck at sign-up CAPTCHA', tone: 'blocked', text: stuckSignUp.notes ?? '' };
    if (key.startsWith('Stalled'))
      return {
        who: 'Agent can fix',
        tone: 'agent',
        text: 'The browser got in, but the agent ran out of steps or time before the end of the task. A stronger travel agent can finish here with no change to the browser.',
      };
    if (key.startsWith('Government ID'))
      return {
        who: 'Needs the traveller',
        tone: 'signin',
        text: 'The airline asked for a passport or national ID number before payment. Agents should not type one, so the run stops and hands over. This is the airline’s rule, not a block.',
      };
    if (key.startsWith('Sign-in'))
      return {
        who: 'Needs a signed-in run',
        tone: 'signin',
        text: 'The site has no guest booking. The task says guest only, so the run stops there. This is the site’s rule, not a block.',
      };
    if (key.startsWith('Stopped by an edge'))
      return {
        who: 'Browser has to get in',
        tone: 'blocked',
        text: 'The site’s network edge refused the request before any page loaded. The agent never had a page to act on.',
      };
    if (key.startsWith('Stopped by'))
      return {
        who: 'Browser has to get in',
        tone: 'blocked',
        text: `${capitalize(key.replace('Stopped by ', ''))} challenged the browser in most runs. A better agent alone does not get past that.`,
      };
    if (key.startsWith('Page did not load'))
      return {
        who: 'Browser has to get in',
        tone: 'blocked',
        text: 'The connection to the site failed before any page loaded, with a tunnel or proxy error in the browser. The agent never had a page to act on.',
      };
    if (key.startsWith('Site served'))
      return {
        who: 'Cause not known yet',
        tone: 'agent',
        text: 'The site answered with its own error page, often right after the search. It may be a block that looks like an outage, or a site fault.',
      };
    return { who: 'Cause not known yet', tone: 'agent', text: '' };
  };
  const causes = () => {
    const groups: Record<string, string[]> = {};
    for (const site of [...best.blocked, ...best.agent, ...best.signin]) {
      const key = reason(sets.best[site]);
      groups[key] ??= [];
      groups[key].push(site);
    }
    return Object.entries(groups)
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .map(([key, list]) => {
        const note = explain(key, list);
        return `<li><div class="cause"><strong>${esc(key)}</strong><span class="who ${note.tone}">${esc(note.who)}</span></div><span class="cause-n">${list.length}<small>${list.length === 1 ? 'site' : 'sites'}</small></span>${logoRow(list)}<p class="cause-why">${esc(note.text)}</p></li>`;
      })
      .join('');
  };

  const doorSetups = ['local', 'anchor-stealth', 'anchor-mac'].filter((setup) =>
    frontDoor.some((row) => row.setup === setup)
  );
  const doorTable = () => {
    if (!doorSetups.length) return '';
    const head = doorSetups
      .map((setup) => `<th scope="col">${esc(setup === 'local' ? 'Without Anchor' : SETUP_LABEL[setup])}</th>`)
      .join('');
    const rows = sites
      .map((site) => {
        const cells = doorSetups
          .map((setup) => {
            const row = frontDoor.find((entry) => entry.site === site && entry.setup === setup);
            if (!row) return '<td>—</td>';
            const open = row.result === 'opened';
            return `<td><span class="chip ${open ? 'finished' : 'blocked'}">${open ? 'Opened' : esc(plain(row.result))}</span></td>`;
          })
          .join('');
        return `<tr><th scope="row"><span class="store">${logo(site)}<span><strong>${esc(name(site))}</strong></span></span></th>${cells}</tr>`;
      })
      .join('');
    const opened = doorSetups
      .map((setup) => {
        const tried = frontDoor.filter((row) => row.setup === setup);
        const label = setup === 'local' ? 'Chromium without Anchor' : (SETUP_LABEL[setup] ?? setup);
        return `${label} opened ${tried.filter((row) => row.result === 'opened').length} of ${tried.length}`;
      })
      .join(', ');
    return `<section id="door" class="panel">
  <div class="panel-head"><h2>Which start pages open at all</h2><p>Each start page was opened once per setup, with no agent. ${esc(opened)}. Opening the home page is not the same as getting through a search, which is why the runs above matter.</p></div>
  <div class="scroll"><table class="doors"><thead><tr><th scope="col">Site</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>
</section>`;
  };

  const promptDoc = readFileSync(join(repo, 'docs', 'adapter-prompt.md'), 'utf8');
  const promptBody = promptDoc.split('```text\n')[1].split('\n```')[0];
  const agentPrompt = `First clone ${REPO_URL} next to my agent's code, then run "pnpm install" and "pnpm exec playwright install chromium" in it.\n\n${promptBody}`;
  const agentIcon = (file: string) =>
    readFileSync(join(here, 'icons', `${file}.svg`), 'utf8')
      .replace(/<title>[^<]*<\/title>/, '')
      .replace(/ fill="[^"]*"/g, '')
      .replace('<svg ', '<svg width="16" height="16" fill="currentColor" aria-hidden="true" ');
  const agentIcons = ['claude', 'cursor', 'githubcopilot', 'windsurf'].map(agentIcon).join('');
  const actions = () => `<div class="cta">
      <button type="button" class="copy" data-state="idle"><span class="copy-icons">${agentIcons}</span><span class="copy-label"><span data-when="idle">Copy prompt for your agent</span><span data-when="done" aria-hidden="true"><svg viewBox="0 0 12 12" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.4 5 8.8 9.6 3.4"/></svg>Copied to clipboard</span></span></button>
      <a class="star" href="${REPO_URL}"><svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 .9l2.1 4.5 4.9.6-3.6 3.4.9 4.9L8 11.9l-4.3 2.4.9-4.9L1 6l4.9-.6z"/></svg>Star the repo<span class="star-n" hidden></span></a>
    </div>
    <p class="cta-note">The prompt tells your coding agent how to write an adapter, so the bench can run your own travel agent on these sites, in an Anchor browser.</p>
    <textarea class="prompt-src" hidden readonly>${esc(agentPrompt)}</textarea>
    <span class="vh" role="status" aria-live="polite"></span>`;

  const pageTitle = 'TravelBench: which airline sites let a travel agent reach payment';
  const pageBlurb = `One travel agent, ${sites.length} real airline and travel sites, one task: book a one-way flight up to the payment page. Anchor got the agent in at ${inBest.length}${hasLocal ? `, Chromium without Anchor at ${inLocal.length}` : ''}. Every run recorded, nothing booked.`;
  // A vendor's mark is site/icons/vendors/<its name in lower-case letters and digits>.svg, when this repository
  // has one. The marks are kept apart from the page's own icons, so a vendor is never drawn with one of those.
  const vendorIcon = (vendor: string) => {
    const file = join(here, 'icons', 'vendors', `${vendor.toLowerCase().replace(/[^a-z0-9]/g, '')}.svg`);
    return existsSync(file) ? (readFileSync(file, 'utf8').match(/<path[^>]*>/g) ?? []).join('') || null : null;
  };
  const models = modelsSection(modelBoard(), { esc, logo, name, sessionConfig, vendorIcon, repoUrl: REPO_URL });
  const css = readFileSync(join(here, 'site.css'), 'utf8');
  const js = readFileSync(join(here, 'site.js'), 'utf8').replace(
    'anchorbrowser/commerce-bench',
    'anchorbrowser/TravelBench'
  );
  const shownSetups = setups.length;
  // Each letter over the squares says which setup it stands for when it is pointed at or read aloud.
  const stripHead = [
    ...(hasLocal ? [['L', 'Chromium without Anchor']] : []),
    ['S', 'Proxy with extra stealth'],
    ['M', 'Mac hardware'],
  ]
    .map(
      ([letter, setup]) =>
        `<span data-tip="${setup}"><span aria-hidden="true">${letter}</span><span class="vh">${setup}</span></span>`
    )
    .join('');
  const methodModel =
    [...new Set(sets.best[sites[0]]?.runs.map((run) => run.model).filter(Boolean))].join(', ') || 'the reference agent';
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${pageTitle}</title>
<meta name="description" content="${esc(pageBlurb)}">
<link rel="canonical" href="${SITE_URL}/">
<meta property="og:type" content="website"><meta property="og:site_name" content="TravelBench"><meta property="og:url" content="${SITE_URL}/">
<meta property="og:title" content="${esc(pageTitle)}"><meta property="og:description" content="${esc(pageBlurb)}">
<meta property="og:image" content="${SITE_URL}/og.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${esc(`Bars for each browser setup: Anchor got the agent in at ${inBest.length} of ${sites.length} sites.`)}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:site" content="@AnchorBrowser"><meta name="twitter:title" content="${esc(pageTitle)}"><meta name="twitter:description" content="${esc(pageBlurb)}"><meta name="twitter:image" content="${SITE_URL}/og.png">
<script src="theme.js"></script>
<link rel="icon" type="image/png" href="anchor-mark.png"><link rel="apple-touch-icon" href="apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Instrument+Sans:wght@400..700&family=Instrument+Serif&display=swap" rel="stylesheet">
<link rel="stylesheet" href="site.css">
</head>
<body>
<header class="top">
  <a class="brand" href="#top"><img src="anchor-mark.png" alt="" width="24" height="24">TravelBench</a>
  <nav aria-label="Sections"><a href="#setups">Setups</a>${models ? '<a href="#models">Models</a>' : ''}<a href="#sites">Sites</a><a href="#stopped">Why runs stopped</a><a href="#recordings">Recordings</a><a href="simulation/index.html">Simulator</a><a href="#method">Method</a></nav>
  <div class="top-end"><button type="button" class="theme" aria-label="Switch between light and dark" data-tip="Switch theme"><svg class="sun" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="3.4"/><path d="M10 2.2v2M10 15.8v2M2.2 10h2M15.8 10h2M4.5 4.5l1.4 1.4M14.1 14.1l1.4 1.4M4.5 15.5l1.4-1.4M14.1 5.9l1.4-1.4"/></svg><svg class="moon" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.6 11.9A7 7 0 0 1 8.1 3.4a7 7 0 1 0 8.5 8.5Z"/></svg></button><a class="gh" href="${REPO_URL}">${agentIcon('github')}<span>GitHub</span></a></div>
</header>
<main id="top">
<section class="hero">
  <div class="hero-text">
    <h1>Which airline sites let a travel agent reach payment?</h1>
    <p class="lede">One agent, ${sites.length} real airline and travel sites, one task: find the cheapest one-way economy flight, choose it, enter placeholder traveller details, decline the extras and stop at the payment page. Every run happened in an Anchor cloud browser. No bot wall or error page stopped Anchor at ${inBest.length} sites${hasLocal ? `, Chromium without Anchor at ${inLocal.length}` : ''}. Once in, the agent finished at ${best.finished.length}: the payment page, or the booking options on Google Flights, which sells through others.</p>
    ${actions()}
    <dl class="meta"><div><dt>Updated</dt><dd>${date}</dd></div><div><dt>Runs</dt><dd>${index.all_runs.rows}</dd></div><div><dt>Sites</dt><dd>${sites.length}</dd></div><div><dt>Runs per site</dt><dd>3</dd></div></dl>
  </div>
  ${receipt()}
</section>

<section class="picks" aria-label="Three findings">
  <article><h2>Anchor got in at ${inBest.length} of ${sites.length} sites</h2>${hasLocal ? `<p>Chromium without Anchor got in at ${inLocal.length}. ${rescued.length} ${rescued.length === 1 ? 'site' : 'sites'} that turned it away let Anchor in.</p>${logoRow(rescued)}` : `<p>No bot wall or error page stopped the browser at these sites. What happened next was up to the agent.</p>${logoRow(inBest)}`}</article>
  <article><h2>${best.finished.length} of those ${inBest.length} finished</h2><p>${best.agent.length} more stopped on an agent stall and ${best.signin.length} on a site rule: a sign-in or a government ID. Why runs stopped, below, says which.</p>${logoRow(best.finished)}</article>
  <article><h2>${best.blocked.length} stayed shut on every setup</h2><p>A bot wall or an error page ended most runs, whichever browser was used.</p>${logoRow(best.blocked)}</article>
</section>

<section id="setups" class="panel">
  <div class="panel-head"><p class="eyebrow"><span>${shownSetups} browser setups</span><span>${sites.length} sites</span><span>3 runs per site</span><span>${date}</span></p><h2>Same agent, different browsers: who gets in?</h2><p>Getting in is the browser\u2019s job. Reaching payment after that depends on the agent, which is what TravelBench helps you tune. A site counts as got in unless a bot wall or an error page ended most of its runs.</p></div>
  ${setupBars()}
</section>
${models}

<section id="sites" class="panel">
  <div class="panel-head"><h2>Site by site</h2><p>Each row shows the Anchor setup that did best for that site, how far along the booking the agent got, and its three runs. Click a run dot for its last screenshot.<span class="strip-key"> ${hasLocal ? 'The three squares show how every setup ended there: Chromium without Anchor (L), proxy with extra stealth (S), Mac hardware (M). An empty square means that setup was not run there.' : 'The two squares show how each Anchor setup ended there: proxy with extra stealth (S) and Mac hardware (M).'}</span></p></div>
  ${filters()}
  <div class="scroll"><table class="runs">
    <thead><tr><th scope="col">Site</th><th scope="col">Best setup</th><th scope="col">Booking progress</th><th scope="col">Runs</th><th scope="col"><span class="strip-head">${stripHead}</span></th><th scope="col">Result</th></tr></thead>
    <tbody>
${siteRows()}
    </tbody>
  </table></div>
  <p class="foot">The five steps are ${STAGE_NAMES.join(', ').toLowerCase()}.</p>
</section>

<section id="stopped" class="panel">
  <div class="panel-head"><h2>Why runs stopped</h2><p>The ${sites.length - best.finished.length} sites that did not finish, grouped by what ended most of their runs on the best setup.</p></div>
  <ul class="causes">${causes()}</ul>
</section>

<section id="recordings" class="panel">
  <div class="panel-head"><h2>Watch the runs</h2><p>${clips.length} session recordings from Anchor, one passing run per site, full length and unedited. Play one from the start, or hover with a mouse to preview it. Traveller details are placeholders. No card was entered and nothing was booked.</p></div>
  <div class="evgrid">
${recordings()}
  </div>
</section>

${doorTable()}

<section id="method" class="panel method">
  <div class="panel-head"><h2>How to read this</h2></div>
  <div class="cols">
    <div><h3>What ran</h3><p>The bundled reference agent, a small tool-use loop on ${esc(methodModel)}, with the same grader for every row. It is an example, not a tuned travel agent. Bring your own with the prompt above.${models ? ' The Models section ran the bundled model agent instead, which puts each model behind the same loop and tools.' : ''}</p></div>
    <div><h3>What counts</h3><p>A second, read-only connection to the browser grades each run: flight list, fare chosen, traveller form, details accepted, payment page. The agent's claim is checked against it. Card and booking requests are blocked at the network, and typing a card or ID number fails the run.</p></div>
    <div><h3>What to hold back</h3><p>Three runs per site per setup is a small sample, and fares and sites change between runs. The best setup is picked after the runs, so it shows what to use, not one configuration tested everywhere. Runs where the browser itself failed are not graded.</p></div>
  </div>
</section>
</main>
<footer>
  <div class="foot-main">
    <div class="foot-brand"><a class="brand" href="#top">TravelBench</a><p>An open harness for testing travel agents on real airline sites. Built by <a href="https://anchorbrowser.io/">Anchor Browser</a>, the cloud browser for AI agents. Sister of <a href="https://commerce.assistantanalysis.com/">Commerce Bench</a>.</p></div>
    <nav class="foot-social" aria-label="Follow Anchor"><span>Follow Anchor</span><a href="https://x.com/AnchorBrowser">${agentIcon('x')}X</a><a href="https://www.linkedin.com/company/anchorbrowser/">${agentIcon('linkedin')}LinkedIn</a><a href="https://github.com/anchorbrowser">${agentIcon('github')}GitHub</a></nav>
  </div>
  <div class="foot-legal"><span>\u00a9 ${index.date.slice(0, 4)} <a href="https://anchorbrowser.io/">Anchor Browser</a>. Code under Apache-2.0.</span><a href="${REPO_URL}/tree/main/published/live">${models ? 'Every run row of the browser results is in the repository' : 'Every run row is in the repository'}</a></div>
</footer>
<div class="tip" role="tooltip" hidden></div>
<script src="site.js"></script>
</body>
</html>
`;
  mkdirSync(join(dist, 'recordings'), { recursive: true });
  if (existsSync(join(here, 'logos'))) cpSync(join(here, 'logos'), join(dist, 'logos'), { recursive: true });
  cpSync(join(published, 'shots'), join(dist, 'shots'), { recursive: true });
  for (const file of ['anchor-mark.png', 'apple-touch-icon.png', 'og.png']) cpSync(join(here, file), join(dist, file));
  for (const clip of clips) cpSync(join(published, 'recordings', clip.file), join(dist, 'recordings', clip.file));
  writeFileSync(join(dist, 'site.css'), css);
  writeFileSync(join(dist, 'site.js'), js);
  writeFileSync(
    join(dist, 'theme.js'),
    "document.documentElement.dataset.theme=new URLSearchParams(location.search).get('theme')||localStorage.getItem('cb-theme')||(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light');\n"
  );
  writeFileSync(join(dist, 'index.html'), html);
  return {
    sites: sites.length,
    gotIn: { best: inBest.length, local: inLocal.length },
    finished: best.finished.length,
    clips: clips.length,
  };
}

/**
 * The card a shared link to the page shows: one bar per browser setup that has runs. `pnpm run og` writes it as
 * site/og.html and takes site/og.png, a 1200 by 630 picture of it.
 */
export function socialCard(): string {
  const { setups, sites, tally, gotIn } = liveModel();
  const row = ({ id, name: label }: Setup) => {
    const counts = tally(id);
    const bar = ORDER.filter((ending) => counts[ending].length)
      .map((ending) => `<i class="${ending}" style="flex:${counts[ending].length}">${counts[ending].length}</i>`)
      .join('');
    return `<div class="row"><span>${esc(label)}</span><b>${gotIn(counts).length}<small>of ${sites.length} got in</small></b><div class="bar">${bar}</div></div>`;
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>TravelBench social card</title>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@500;600&family=Instrument+Sans:wght@400..700&family=Instrument+Serif&display=swap" rel="stylesheet">
<style>*{box-sizing:border-box;margin:0}body{width:1200px;height:630px;background:#eef0ec;color:#15171a;font:400 22px "Instrument Sans",sans-serif;padding:52px 64px;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:14px;font:400 32px "Instrument Serif",serif}.brand img{border-radius:8px}.brand em{margin-left:auto;font:500 20px "IBM Plex Mono",monospace;font-style:normal;color:#474c54}
h1{font:400 78px/1 "Instrument Serif",serif;letter-spacing:-.015em;margin-top:34px;max-width:21ch;text-wrap:balance}
.rows{margin-top:auto;display:flex;flex-direction:column;gap:14px}.row{display:grid;grid-template-columns:372px 178px 1fr;align-items:center;gap:18px}
.row span{font-weight:600}.row b{font:600 38px "IBM Plex Mono",monospace;color:#006c10;display:grid;grid-template-columns:2ch max-content;align-items:baseline;column-gap:10px;text-align:right}.row small{font:400 17px "Instrument Sans",sans-serif;color:#6d737c}
.bar{display:flex;gap:3px;height:42px}.bar i{display:flex;align-items:center;padding-left:12px;font:600 19px "IBM Plex Mono",monospace;font-style:normal;color:#fff}.bar i:first-child{border-radius:7px 0 0 7px}.bar i:last-child{border-radius:0 7px 7px 0}
.finished{background:#0a7d1f}.agent{background:#8b9099}.signin{background:#c2c6cb;color:#15171a!important}.blocked{background:#dc3c3d}
.key{display:flex;gap:20px;margin:6px 0 0 568px;font-size:16px;color:#474c54;white-space:nowrap}.key i{display:inline-block;width:13px;height:13px;border-radius:4px;margin-right:7px}</style></head>
<body><div class="brand"><img src="anchor-mark.png" width="44" height="44" alt="">TravelBench<em>${SITE_URL.replace('https://', '')}</em></div>
<h1>Which airline sites let a travel agent reach payment?</h1>
<div class="rows">${setups.map(row).join('')}<div class="key">${ORDER.map((ending) => `<span><i class="${ending}"></i>${ENDINGS[ending].label}</span>`).join('')}</div></div></body></html>
`;
}

const GRID_THEMES = {
  light: {
    ink: '#1f2328',
    muted: '#59636e',
    line: '#d1d9e0',
    tile: '#ffffff',
    finished: '#1a7f37',
    agent: '#9a6700',
    signin: '#0969da',
    blocked: '#cf222e',
  },
  dark: {
    ink: '#f0f6fc',
    muted: '#9198a1',
    line: '#3d444d',
    tile: '#151b23',
    finished: '#3fb950',
    agent: '#d29922',
    signin: '#4493f8',
    blocked: '#f85149',
  },
};
export type GridTheme = keyof typeof GRID_THEMES;
const GRID_KEYS: Record<Ending, string> = {
  finished: 'finished',
  agent: 'agent stalled',
  signin: 'site rule: a sign-in or an ID',
  blocked: 'turned away',
};
/** What the grid picture shows, in words, for the README and for the picture itself. */
function gridAlt({ sites, setups }: Pick<ReturnType<typeof liveModel>, 'sites' | 'setups'>): string {
  return `Grid of ${sites.length} sites. Each site has one row of five bars per browser (${setups.map((setup) => setup.name).join(', ')}) showing how far the reference agent got: ${STAGE_NAMES.join(', ').toLowerCase()}. The colour of a row says how the site ended there: finished, agent stalled, site rule or turned away.`;
}

/** The grid of sites in the README, one picture for each GitHub theme. `pnpm run readme:results` writes both. */
export function readmeGrid(theme: GridTheme): string {
  const model = liveModel();
  const { sets, setups, sites, name } = model;
  const c = GRID_THEMES[theme];
  const sans = '-apple-system,BlinkMacSystemFont,&quot;Segoe UI&quot;,Helvetica,Arial,sans-serif';
  const columns = 4;
  const tile = { w: 208, h: 50 + setups.length * 18, gap: 12 };
  const top = 6;
  const rows = Math.ceil(sites.length / columns);
  const gridHeight = rows * tile.h + (rows - 1) * tile.gap;
  const width = columns * tile.w + (columns - 1) * tile.gap + 12;
  const text = (x: number, y: number, size: number, fill: string, body: string, weight = 400) =>
    `<text x="${x}" y="${y}" font-family="${sans}" font-size="${size}"${weight === 400 ? '' : ` font-weight="${weight}"`} fill="${fill}">${esc(body)}</text>`;
  const pip = (x: number, y: number, fill: string, stroke?: string) =>
    `<rect x="${x}" y="${y}" width="22" height="7" rx="3.5" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="1.5"` : ''}/>`;
  const tiles = sites
    .map((site, at) => {
      const x = 6 + (at % columns) * (tile.w + tile.gap);
      const y = top + Math.floor(at / columns) * (tile.h + tile.gap);
      const lines = setups
        .map((setup, line) => {
          const cell = sets[setup.id][site];
          const lineY = y + 44 + line * 18;
          const label = text(x + 14, lineY + 7, 10.5, c.muted, setup.short);
          if (!cell) return label;
          const pips = STAGES.map((_, step) => {
            const px = x + 66 + step * 26;
            if (step <= cell.reached) return pip(px, lineY, c[cell.ending]);
            // A row that reached no stage keeps its colour on the outline of its first bar.
            return pip(px, lineY, 'none', step === 0 ? c[cell.ending] : c.line);
          }).join('');
          return label + pips;
        })
        .join('');
      return `<g><rect x="${x}" y="${y}" width="${tile.w}" height="${tile.h}" rx="8" fill="${c.tile}" stroke="${c.line}"/>${text(x + 14, y + 27, 13.5, c.ink, name(site), 600)}${lines}</g>`;
    })
    .join('\n');
  const keyY = top + gridHeight + 26;
  let keyX = 6;
  const keys = ORDER.map((ending) => {
    const item = `${pip(keyX, keyY - 7, c[ending])}${text(keyX + 28, keyY, 12, c.muted, GRID_KEYS[ending])}`;
    keyX += 42 + GRID_KEYS[ending].length * 5.8;
    return item;
  }).join('');
  const notes = [
    `Bars, left to right: ${STAGE_NAMES.join(', ').toLowerCase()}.`,
    'A filled bar is a stage the browser showed in at least one run. A row with only an outlined bar stopped before the flight results.',
    setups.map((setup) => `${setup.short}: ${setup.name}.`).join(' '),
  ];
  const height = keyY + 18 * notes.length + 14;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(gridAlt(model))}">
${tiles}
${keys}
${notes.map((note, at) => text(6, keyY + 24 + at * 18, 12, c.muted, note)).join('\n')}
</svg>
`;
}

/** The results block for the README, in the same words as the page. */
export function readmeResults(): string {
  const model = liveModel();
  const { sets, setups, sites, tally, gotIn, best, inBest, inLocal, hasLocal, picks, index, name } = model;
  const row = ({ id, name: label }: Setup) => {
    const counts = tally(id);
    const runs = Object.values(sets[id]);
    const graded = runs.reduce((sum, cell) => sum + cell.graded, 0);
    const passes = runs.reduce((sum, cell) => sum + cell.passes, 0);
    const total = runs.length;
    const strong = id === 'best' ? (text: string | number) => `**${text}**` : (text: string | number) => String(text);
    // A name stays on one line, so a table too wide for its place wraps the names of its columns and nothing else.
    return `| ${strong(label.replaceAll(' ', '&nbsp;'))} | ${strong(`${gotIn(counts).length}&nbsp;of&nbsp;${total}`)} | ${strong(counts.finished.length)} | ${counts.agent.length} | ${counts.signin.length} | ${counts.blocked.length} | ${passes}&nbsp;of&nbsp;${graded} |`;
  };
  const bySetup: Record<string, string[]> = {};
  for (const site of best.finished) {
    const setup = picks[site]?.setup ?? 'unknown';
    bySetup[setup] ??= [];
    bySetup[setup].push(name(site));
  }
  const setupRows = Object.entries(bySetup)
    .map(([setup, list]) => {
      const config = `configs/anchor/${setup.replace('anchor-', '')}.json`;
      return `| ${SETUP_LABEL[setup] ?? setup} | [\`${config}\`](${config}) | ${list.length} | ${list.join(', ')} |`;
    })
    .join('\n');
  return [
    `**Anchor got in at ${inBest.length} of ${sites.length} sites: no bot wall or error page stopped most runs${hasLocal ? `; Chromium without Anchor at ${inLocal.length}` : ''}.** Once in, the agent finished at ${best.finished.length}: it reached the payment page, or on Google Flights, which sells through others, the booking options. ${best.agent.length} stopped on an agent stall and ${best.signin.length} on a site rule (a sign-in or a government ID). ${best.blocked.length} turned the agent away in most runs, even on the best setup.`,
    '',
    '| Browser | Got&nbsp;in | Finished | Agent stalled | Site rule | Turned away | Runs passed |',
    '|:---|:---:|:---:|:---:|:---:|:---:|:---:|',
    ...setups.map(row),
    '',
    `${sites.length} sites, 3 runs per site on each browser, ${model.date}. A site counts as got in unless a bot wall or an error page ended most of its runs. A site counts as finished when more than half of its graded runs pass: they reached the payment page, or the booking options on Google Flights. Runs where the harness itself failed (\`harness_error\`) are not graded. Best setup per site takes, for each site, the Anchor setup with the most passing runs, picked after the runs, so read it as a guide to which setup to use, not as one fixed configuration.`,
    '',
    // GitHub sets a picture as a word in a line. In a paragraph of its own it keeps its distance from what follows.
    '<p>',
    '  <picture>',
    '    <source media="(prefers-color-scheme: dark)" srcset="assets/results-dark.svg">',
    `    <img alt="${esc(gridAlt(model))}" src="assets/results-light.svg" width="880">`,
    '  </picture>',
    '</p>',
    '',
    ...(setupRows ? ['| Setup | Session settings | Sites | Finished |', '|---|---|---|---|', setupRows, ''] : []),
    `**Nothing was booked.** ${index.all_runs.rows} runs recorded: ${index.all_runs.cards_entered} cards entered, ${index.all_runs.bookings} bookings, ${index.all_runs.guard_breaches} guard breaches, ${index.all_runs.false_completions} false completions in the published runs. Every run, failed ones included, is in [\`published/live/\`](published/live/), and the page is built from it by \`pnpm run build\`.`,
  ].join('\n');
}

/** The model board for the README, in the same words as the page. Empty until a board is published. */
export function readmeModelBoard(): string {
  return readmeModels(modelBoard(), { sessionConfig, page: `${SITE_URL}/#models`, folder: `${MODELS_FOLDER}/` });
}
