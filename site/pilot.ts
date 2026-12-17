import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const words = z
  .string()
  .min(1)
  .refine((s) => !/[<>&"']/.test(s));
const airport = z.string().regex(/^[A-Z]{3}$/);
const snapshot = z.strictObject({
  observed: z.iso.date(),
  departure: z.iso.date(),
  method: words,
  routes: z
    .array(
      z.strictObject({
        key: z.enum(['google', 'southwest', 'jetblue', 'easyjet']),
        name: words,
        from: airport,
        to: airport,
        browser: words,
        stage: words,
        outcome: words,
        note: words,
        quote: z
          .strictObject({
            flight: words,
            currency: z.literal('USD'),
            amount: z.int().positive(),
            nonstop: z.literal(true),
            durationMinutes: z.int().positive(),
            checkedBagsIncluded: z.int().nonnegative(),
            carryOnIncluded: z.int().nonnegative(),
          })
          .nullable(),
        screens: z.array(z.enum(['form', 'results', 'detail', 'final'])).min(2),
      })
    )
    .length(4),
});

export async function writePilot(source: string, dist: string) {
  const pilot = snapshot.parse(JSON.parse(await readFile(join(source, 'live', 'pilot.json'), 'utf8')));
  assert.equal(new Set(pilot.routes.map((route) => route.key)).size, pilot.routes.length);
  for (const route of pilot.routes) {
    assert.ok(route.screens.includes('form') && route.screens.includes('final'));
    if (route.quote) assert.ok(route.screens.includes('detail'));
    const dir = join('live', route.key);
    await mkdir(join(dist, dir), { recursive: true });
    for (const screen of route.screens) {
      const name = `${screen}.png`;
      const png = await readFile(join(source, dir, name));
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      await writeFile(join(dist, dir, name), png);
    }
  }
  const featured = pilot.routes.find((route) => route.quote);
  assert.ok(featured?.quote);
  const price = `${featured.quote.currency} ${(featured.quote.amount / 100).toFixed(2)}`;
  const count = pilot.routes.filter((route) => route.quote).length;
  const style = await readFile(new URL('../src/report.css', import.meta.url), 'utf8');
  const date = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
  const plane = `<svg viewBox="0 0 32 32" width="28" height="28" fill="currentColor" aria-hidden="true">
    <path d="M2 14.6 13 13 7 3h3.6L21 13h6.6q4.4 0 4.4 3t-4.4 3H21L10.6 29H7l6-10-11-1.6L0 11h2z"/></svg>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="description" content="TravelBench follows browser agents from airport selection to flight details, with screenshots of real searches and their stopping points.">
    <title>TravelBench · Live flight searches by Anchor Browser</title><style>${style}
    .proof { display:grid; grid-template-columns:1fr 1fr; gap:24px; margin-top:26px; }
    .proof img { width:100%; display:block; border:1px solid var(--rule); border-radius:8px; margin-bottom:8px; }
    .proof a { font-size:15px; } .sources { display:flex; flex-wrap:wrap; gap:20px; padding:16px 0; }
    summary { grid-template-columns:1fr 1fr 1.2fr 1.2fr 16px; }
    summary span:nth-child(3) {font:inherit;color:var(--muted)}
    .links {flex-wrap:wrap;gap:16px} .meta {flex-wrap:wrap}
    @media(max-width:740px){.proof {grid-template-columns:1fr} nav {flex-wrap:wrap; padding:12px 0}
      .links{order:1;width:100%;gap:12px} summary {grid-template-columns:1fr 1fr 16px}
      summary span:nth-child(3) {grid-column:1; grid-row:2}summary strong {grid-column:2;grid-row:2;text-align:left}summary::after {grid-column:3;grid-row:1}}
    </style></head><body>
    <header><nav><a class="brand" href="#top">${plane} TravelBench</a>
      <div class="links"><a href="#routes">Live pilot</a><a href="#evidence">Evidence</a><a href="simulation/index.html">Simulator</a>
      <a href="#method">Method</a></div><a class="download" href="https://github.com/anchorbrowser/TravelBench">GitHub ↗</a>
    </nav></header>
    <main id="top"><section class="hero"><div>
      <h1>How far can a browser get on a real flight search?</h1>
      <p>We submitted four one-way searches. Only Google Flights showed a flight number and fare together. Selecting it led to an error. No booking was made.</p>
      <p class="note">Interactive pilot on ${date(pilot.observed)} · Departure ${date(pilot.departure)} · One adult</p>
      <div class="meta"><span><b>${pilot.routes.length}</b> searches</span><span><b>${count}</b> verified fare</span><span><b>0</b> bookings</span></div>
    </div>
    <aside aria-label="Observed fare, not a ticket">
      <div class="stub"><b>Observed fare</b><span>Not a ticket</span></div>
      <div class="airports">${featured.from}<i></i>${plane}<i></i>${featured.to}</div>
      <dl><div><dt>Flight</dt><dd>${featured.quote.flight}</dd></div><div><dt>Departure</dt><dd>${date(pilot.departure)}</dd></div>
        <div><dt>Cabin</dt><dd>Economy</dd></div><div><dt>Stops</dt><dd>Nonstop</dd></div></dl>
      <div class="tear"><span>Displayed fare</span><b>${price}</b></div><div class="code" aria-hidden="true"></div>
    </aside></section>
    <section id="routes"><h2>Where each search stopped</h2>
      <p>Open a route to inspect the form and final screen. Verification challenges and site errors are different outcomes.</p><br>
      ${pilot.routes
        .map(
          (r) => `<details><summary><b>${r.from} → ${r.to}</b><span>${r.name}</span>
        <span>${r.stage}</span><strong class="${r.quote ? 'assisted' : 'fail'}">${r.outcome}</strong></summary>
        <div class="detail"><p>${r.note}</p><small>${r.browser}</small><div class="sources">
          ${r.screens.map((s) => `<a href="live/${r.key}/${s}.png" target="_blank" rel="noopener">${s[0].toUpperCase()}${s.slice(1)} ↗</a>`).join('')}
        </div></div></details>`
        )
        .join('')}
    </section>
    <section id="evidence"><h2>From a fare to an error</h2><p>${featured.note}</p>
      <div class="proof">${['detail', 'final']
        .map(
          (step, i) => `<a href="live/${featured.key}/${step}.png" target="_blank" rel="noopener">
        <img src="live/${featured.key}/${step}.png" loading="lazy" width="1500" style="height:auto" alt="${i ? 'Google Flights shows an error after selection' : 'Expanded Google Flights itinerary and price'}">
        ${i ? 'After selecting the flight' : 'The fare shown on the itinerary'} ↗</a>`
        )
        .join('')}</div>
    </section>
    <section id="method"><h2>How to read these results</h2>
      <p>${pilot.method} We used fresh browser profiles on two cloud machines to inspect the real sites. We did not enter passenger details, solve challenges, create holds or pay.</p>
      <p>The pilot shows one documented search per site, not every development attempt. A separate scripted replay can stop earlier or later. No simulated score is included in these observations.</p>
      <div class="sources"><a href="live/pilot.json">Pilot data</a><a href="simulation/index.html">78 simulator runs</a>
      <a href="https://github.com/anchorbrowser/TravelBench#live-search">Run the live benchmark ↗</a></div>
    </section></main></body></html>`;
  await writeFile(join(dist, 'live', 'pilot.json'), JSON.stringify(pilot, null, 2));
  await writeFile(join(dist, 'index.html'), html);
}
