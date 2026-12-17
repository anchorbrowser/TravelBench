import type { Page } from 'playwright';
import type { Capture, FlightQuote, LiveTask } from './live.js';

function dates(day: string) {
  const date = new Date(`${day}T12:00:00Z`);
  const display = (options: Intl.DateTimeFormatOptions) =>
    date.toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
  const [year, month, number] = day.split('-');
  return {
    full: display({ month: 'long', day: 'numeric', year: 'numeric' }),
    short: display({ month: 'short', day: 'numeric', year: 'numeric' }),
    month: display({ month: 'short' }),
    number: Number(number),
    year,
    us: `${month}/${number}`,
    uk: `${number}/${month}/${year}`,
  };
}

async function selectDay(page: Page, date: string) {
  const uk = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
  const day = page.getByRole('button', { name: new RegExp(`^(?:${dates(date).full}|${uk})\\b`, 'i') });
  for (let i = 0; i <= 12; i++) {
    if (
      await day.waitFor({ timeout: 900 }).then(
        () => true,
        () => false
      )
    ) {
      await day.click();
      return;
    }
    const next = page.getByRole('button', { name: /next month/i });
    if (i === 12 || !(await next.isEnabled())) break;
    await next.click();
  }
  throw new Error('Departure date unavailable');
}

async function jetBlue(page: Page, task: LiveTask) {
  const type = page.getByRole('button', { name: /trip type/i });
  if (!(await type.innerText()).match(/one-way/i)) {
    await type.click();
    const oneWay = page.getByRole('option', { name: /^one-way$/i });
    // The server-rendered button can be visible before the booking widget attaches its handlers.
    if (
      !(await oneWay.waitFor({ timeout: 1800 }).then(
        () => true,
        () => false
      )) &&
      (await type.getAttribute('aria-expanded')) !== 'true'
    )
      await type.click();
    await oneWay.click();
  }
  const fields = [];
  for (const [name, code] of [
    ['From', task.from],
    ['To', task.to],
  ]) {
    const input = page.getByRole('combobox', { name, exact: true });
    await input.click();
    await input.fill(code);
    await page.getByRole('option', { name: new RegExp(`\\b${code}\\b`) }).click();
    const value = await input.inputValue();
    if (!value.includes(`(${code})`)) throw new Error('Airport not confirmed');
    fields.push(value);
  }
  const depart = page.getByRole('textbox', { name: 'Depart', exact: true });
  await depart.click();
  const date = dates(task.date);
  await selectDay(page, task.date);
  if (
    !(await depart.inputValue()).includes(`${date.month} ${date.number}`) ||
    !(await type.innerText()).match(/one-way/i) ||
    !(await page.getByRole('button', { name: '1 Adult', exact: true }).isVisible())
  ) {
    throw new Error('Trip not confirmed');
  }
  return `${fields.join(' → ')} · ${date.full} · one way · 1 adult`;
}

async function southwest(page: Page, task: LiveTask) {
  const type = page.getByRole('combobox', { name: 'Trip type options' });
  await type.click();
  await page.getByRole('option', { name: /one[ -]way/i }).click();
  for (const [name, code] of [
    ['Depart*', task.from],
    ['Arrive*', task.to],
  ]) {
    const input = page.getByRole('combobox', { name, exact: true });
    await input.click();
    await input.fill(code);
    await page.getByRole('option', { name: new RegExp(`- ${code}$`) }).click();
    await input.press('Escape');
    if ((await input.inputValue()) !== code) throw new Error('Airport not confirmed');
  }
  const date = dates(task.date);
  const depart = page.getByRole('textbox', { name: /^Depart date/i });
  await depart.click();
  await depart.press('ControlOrMeta+a');
  await depart.pressSequentially(date.us.replace('/', ''));
  await depart.press('Tab');
  const text = await page.locator('body').innerText();
  if (
    !text.includes(date.short) ||
    !text.includes('One-way') ||
    (await page.getByRole('combobox', { name: 'Passenger Selector' }).inputValue()) !== '1'
  ) {
    throw new Error('Trip not confirmed');
  }
  return `${task.from} → ${task.to} · ${date.short} · one way · 1 passenger`;
}

async function easyJet(page: Page, task: LiveTask) {
  const decline = page.getByRole('button', { name: /decline advertising cookies/i });
  await page.addLocatorHandler(decline, () => decline.click());
  const from = page.getByRole('textbox', { name: 'From', exact: true });
  const to = page.getByRole('textbox', { name: 'To', exact: true });
  for (const [input, code] of [
    [from, task.from],
    [to, task.to],
  ] as const) {
    await input.click();
    await input.fill(code);
    await page.getByRole('radio', { name: new RegExp(`\\b${code}\\b`) }).click();
  }
  const date = dates(task.date);
  const depart = page.getByPlaceholder('Choose your dates');
  await depart.click();
  // The airport text isn't committed until focus leaves the autocomplete.
  const fields = [await from.inputValue(), await to.inputValue()];
  if (!fields[0].includes(`(${task.from})`) || !fields[1].includes(`(${task.to})`))
    throw new Error('Airport not confirmed');
  const toggle = page.getByRole('switch', { name: 'Return trip' });
  await page.getByRole('switch', { name: /Return trip|One way/ }).waitFor();
  if ((await toggle.isVisible()) && (await toggle.isChecked())) await toggle.click();
  await selectDay(page, task.date);
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  if (
    (await depart.inputValue()) !== `${date.uk} - One way` ||
    (await page.getByRole('textbox', { name: 'Who' }).inputValue()) !== '1 adult'
  )
    throw new Error('Trip not confirmed');
  return `${fields.join(' → ')} · ${date.uk} · one way · 1 adult`;
}

const carriers = {
  'jetblue.com': { form: jetBlue, name: 'JetBlue', flight: /\bB6\s?\d{1,4}\b/i },
  'southwest.com': { form: southwest, name: 'Southwest', flight: /\bWN\s?\d{1,4}\b/i },
  'easyjet.com': { form: easyJet, name: 'easyJet', flight: /\b(?:EZY|EJU|EZS|U2)\s?\d{1,4}\b/i },
};

function localTime(value: string) {
  const [hours, minutes] = value.split(':');
  const hour = /[ap]m/i.test(value) ? (Number(hours) % 12) + (/pm/i.test(value) ? 12 : 0) : Number(hours);
  return `${String(hour).padStart(2, '0')}:${minutes.slice(0, 2)}`;
}

export async function airline(page: Page, task: LiveTask, capture: Capture): Promise<FlightQuote | undefined> {
  const carrier = carriers[task.site as keyof typeof carriers];
  const form = await carrier.form(page, task);
  await capture('form', form);
  const search = page.getByRole('button', {
    name: task.site === 'easyjet.com' ? 'Show flights' : 'Search flights',
    exact: true,
  });
  await search.click();
  await capture('submitted', `Search submitted: ${form}`);
  const results = page
    .locator('article, [role="listitem"], li, tr, [data-testid*="flight-card" i]')
    .filter({ visible: true, hasText: carrier.flight })
    .filter({ hasText: /\b(?:non[ -]?stop|0 stops)\b/i });
  await results
    .first()
    .or(
      page
        .getByText(
          /unable to process|something (?:has )?gone wrong|captcha|enter the characters|no flights (?:found|available)|access denied/i
        )
        .first()
    )
    .first()
    .waitFor({ timeout: 20000 });
  if (!(await results.first().isVisible())) return;
  const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  const date = dates(task.date);
  if (![date.full, date.short, date.uk, `${date.number} ${date.month} ${date.year}`].some((d) => text.includes(d)))
    return;
  for (const card of (await results.all()).slice(0, 30)) {
    const detail = (await card.innerText()).replace(/\s+/g, ' ').trim();
    if (detail.length > 800 || !new RegExp(`\\b${task.from}\\b.*\\b${task.to}\\b`).test(detail)) continue;
    const flights = detail.match(new RegExp(carrier.flight, 'gi'));
    const times = detail.match(/\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[ap]m)?\b/gi);
    const prices = detail.match(task.currency === 'USD' ? /\$\s?[\d,]+(?:\.\d{2})?/g : /£\s?[\d,]+(?:\.\d{2})?/g);
    if (
      flights?.length !== 1 ||
      times?.length !== 2 ||
      prices?.length !== 1 ||
      /\b(?:from|starting at)\s*[$£]/i.test(detail)
    )
      continue;
    await capture('results', form);
    await card.scrollIntoViewIfNeeded();
    await capture('detail', detail);
    return {
      flight: flights[0],
      airline: carrier.name,
      nonstop: true,
      depart: localTime(times[0]),
      arrive: localTime(times[1]),
      currency: task.currency,
      amount: Math.round(Number(prices[0].replace(/[^\d.]/g, '')) * 100),
    };
  }
}
