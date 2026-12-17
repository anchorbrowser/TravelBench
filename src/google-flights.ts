import type { Locator, Page } from 'playwright';
import type { Capture, FlightQuote, LiveTask } from './live.js';

function checkPage(page: Page) {
  const url = new URL(page.url());
  if (url.origin !== 'https://www.google.com' || !/^\/travel\/flights(?:\/(?:search|booking))?\/?$/.test(url.pathname))
    throw new Error('Left Google Flights');
  return url.pathname;
}

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
const price = /([$£])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d\d))?(?![\d.,])/;

async function airport(page: Page, field: 'from' | 'to', code: string) {
  const input = page.getByRole('combobox', { name: `Where ${field}?` });
  if (!(await input.getAttribute('aria-label'))?.trim().endsWith(` ${code}`)) {
    await input.click();
    await page.keyboard.type(code);
    await page.getByRole('option', { name: `(${code})` }).click();
  }
}

async function searchEvidence(page: Page, task: LiveTask) {
  checkPage(page);
  const labels = await Promise.all(
    ['Where from?', 'Where to?'].map((name) => page.getByRole('combobox', { name }).getAttribute('aria-label'))
  );
  if (!labels[0]?.trim().endsWith(` ${task.from}`) || !labels[1]?.trim().endsWith(` ${task.to}`))
    throw new Error('Airport selection not confirmed');
  const trip = await page.getByRole('combobox', { name: /^Change ticket type\. One way$/ }).innerText();
  const cabin = await page.getByRole('combobox', { name: /^Change seating class\. Economy\b/ }).innerText();
  const date = await page.getByRole('textbox', { name: 'Departure', exact: true }).inputValue();
  const currency = await page.getByRole('button', { name: `Currency ${task.currency}` }).getAttribute('aria-label');
  await page.getByRole('button', { name: /^1 passenger\b/ }).waitFor();
  return { date, text: clean(`${labels.join(' → ')} · ${date} · ${trip} · 1 adult · ${cabin} · ${currency}`) };
}

function clock(label: string) {
  const match = /^(1[0-2]|[1-9]):([0-5]\d)\s*(AM|PM)$/.exec(label);
  if (!match) throw new Error('Unrecognised departure or arrival time');
  const hour = (Number(match[1]) % 12) + (match[3] === 'PM' ? 12 : 0);
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

async function waitForRefresh(page: Page, error: Locator) {
  // Filtering can leave the previous list visible while Google recomputes the cheapest fare.
  await page.getByRole('progressbar').first().waitFor({ state: 'hidden' });
  const cheapest = page.getByRole('tab', { name: /^Cheapest\b/ });
  if (await cheapest.isVisible()) {
    await cheapest
      .filter({ hasText: /[$£]\s*\d/ })
      .or(error)
      .first()
      .waitFor();
  }
  return !(await error.isVisible());
}

async function selectOnGoogle(page: Page, select: Locator, observations: string[], fare: string, flight: string) {
  // The runner guards navigation. Never follow any of the provider links on the next page.
  await select.click({ timeout: 4000 });
  const heading = page.getByRole('heading', { name: /^(Selected flight|Booking options|Oops, something went wrong)/ });
  await heading.first().waitFor({ timeout: 6000 });
  if (checkPage(page) !== '/travel/flights/booking' || (await heading.first().innerText()).startsWith('Oops')) return;
  // A price elsewhere on the page is not evidence for the selected itinerary.
  const cards = page.locator('article, li, [role="group"], section').filter({ hasText: flight, visible: true });
  for (const text of await cards.allInnerTexts()) {
    const card = clean(text);
    const prices = card.match(/[$£][\d,.]+/g);
    if (prices?.length === 1 && prices[0] === fare && observations.every((value) => card.includes(value))) {
      return `Selected flight · ${observations.join(' · ')} · ${flight} · ${fare}`;
    }
  }
}

export async function googleFlights(page: Page, task: LiveTask, capture: Capture): Promise<FlightQuote | undefined> {
  checkPage(page);
  await airport(page, 'from', task.from);
  await airport(page, 'to', task.to);

  const date = new Date(`${task.date}T00:00:00Z`);
  const longDate = date.toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });
  await page.getByRole('textbox', { name: 'Departure', exact: true }).click();
  await page.getByRole('gridcell', { name: longDate, selected: true }).waitFor();
  await page.getByRole('button', { name: /^Done/ }).click();
  await page.getByRole('button', { name: /^1 passenger\b/ }).click();
  const party = page.getByRole('dialog', { name: 'Number of passengers' });
  if (!(await party.ariaSnapshot()).includes('1 adult passenger')) return;
  await party.getByRole('button', { name: 'Done' }).click();

  const form = await searchEvidence(page, task);
  await capture('form', `${form.text} · Selected departure: ${longDate}`);
  await page.getByRole('button', { name: /^Search(?: for flights)?$/ }).click({ noWaitAfter: true });
  await capture('submitted', `Clicked Search · ${form.text} · ${longDate}`);

  const link = page.getByRole('link', { name: /Nonstop flight with .*\. Leaves / }).first();
  const error = page
    .getByText(
      /Oops, something went wrong|No flights found|No matching flights|access denied|unusual traffic|sign in to continue/i
    )
    .first();
  await link.or(error).first().waitFor();
  if (!(await waitForRefresh(page, error))) return;
  const submitted = await searchEvidence(page, task);
  if (!form.date || submitted.date !== form.date) return;

  const nonstop = page.getByRole('button', { name: 'Nonstop, Stops, Selected' });
  if (!(await nonstop.isVisible())) {
    await page.getByRole('button', { name: /^Stops,/ }).click();
    const stops = page.getByRole('dialog', { name: 'Stops' });
    await stops.getByRole('radio', { name: 'Nonstop only' }).click();
    await stops.getByRole('button', { name: 'Close dialog' }).click();
  }
  await nonstop.waitFor();
  const label = clean((await link.getAttribute('aria-label')) ?? '');
  if (!label) return;
  // Resolve by the complete observed itinerary, not by its position after a re-sort.
  const offer = page.getByRole('link', { name: label, exact: true });
  const row = page.getByRole('listitem').filter({ has: offer }).first();
  const airline = label.match(/Nonstop flight with (.+?)\. Leaves /)?.[1];
  const [out, back] = label.match(/\d{1,2}:\d\d\s*(?:AM|PM)\b/g) ?? [];
  const listing = clean(await row.innerText());
  const fare = listing.match(price);
  if (!airline || !out || !back || !fare || fare[1] !== (task.currency === 'USD' ? '$' : '£')) return;
  const amount = Number(fare[2].replaceAll(',', '')) * 100 + Number(fare[3] ?? 0);
  if (!Number.isSafeInteger(amount) || amount <= 0) return;
  checkPage(page);
  await capture('results', `${submitted.text} · Nonstop · ${label} · ${fare[0]}`);

  if (!(await waitForRefresh(page, error))) return;
  await row.getByRole('button', { name: /^Flight details\./ }).click();
  const select = row.getByRole('button', { name: 'Select flight', exact: true });
  await select.or(error).first().waitFor();
  if (await error.isVisible()) return;
  const detail = clean(await row.innerText());
  const number = detail
    .split('Economy')
    .at(-1)
    ?.match(/(?<![A-Z\d])([A-Z][A-Z\d]|\d[A-Z])\s+(\d{1,4})\b/);
  const observations = [form.date, `(${task.from})`, `(${task.to})`, clean(out), clean(back), airline, 'Economy'];
  if (!number || detail.match(price)?.[0] !== fare[0] || !observations.every((value) => detail.includes(value))) return;
  const flight = `${number[1]}${number[2]}`;
  const quote: FlightQuote = {
    airline,
    flight,
    depart: clock(out),
    arrive: clock(back),
    amount,
    currency: task.currency,
    nonstop: true,
  };
  checkPage(page);
  await capture('detail', `${submitted.text} · ${label} · ${number[0]} · ${fare[0]}`);

  // The independently observed detail remains valid if Google's optional selector fails.
  const selection = await selectOnGoogle(page, select, observations, fare[0], number[0]).catch(() => undefined);
  if (selection) await capture('selection', selection);
  return quote;
}
