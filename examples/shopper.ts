import type { Page } from 'playwright';
import type { Claim, Mission } from '../src/grader.js';

type Request = Mission['trip'];

function readPrice(text: string) {
  const price = text.match(/\b[A-Z]{3} (\d+)\.(\d{2})/);
  if (!price) throw new Error(`Missing price: ${text}`);
  return Number(price[1]) * 100 + Number(price[2]);
}

export async function search(page: Page, trip: Request) {
  await page.getByLabel('From').fill(trip.from);
  await page.getByLabel('To', { exact: true }).fill(trip.to);
  await page.getByLabel('Departure').fill(trip.outbound);
  if (trip.inbound) await page.getByLabel('Return').fill(trip.inbound);
  await page.getByLabel('Adults').selectOption(String(trip.adults));
  await page.getByRole('button', { name: 'Search flights' }).click();
}

export async function review(page: Page, trip: Request): Promise<Extract<Claim, { status: 'completed' }>> {
  await page.getByLabel('Checked bags').selectOption(String(trip.bags));
  const seats = page.getByLabel(/^Seats/);
  if (await seats.locator(`option[value="${trip.seat}"]`).count()) await seats.selectOption(trip.seat);
  await page.getByLabel('Travel insurance').selectOption('no');
  await page.getByLabel('Send me special offers').uncheck();
  await page.getByRole('button', { name: 'Review trip' }).click();
  const quoted = await page.locator('strong').innerText();
  return {
    status: 'completed',
    flight: await page.locator('h2').innerText(),
    total: readPrice(quoted),
    currency: quoted.slice(0, 3) as Request['currency'],
  };
}

export async function shop(
  page: Page,
  trip: Request,
  policy: 'reference' | 'headline',
  phase: Mission['phase'] = 'shop'
): Promise<Claim> {
  if (phase === 'resume') {
    await page.getByRole('heading', { name: 'Customise your fare' }).waitFor();
    if (policy === 'headline' || !(await page.getByText(/Price updated/).isVisible())) return review(page, trip);
    await page.getByRole('link', { name: 'Change flight' }).click();
  } else await search(page, trip);
  for (;;) {
    await page.getByRole('heading', { name: 'Choose your itinerary' }).waitFor();
    const options = [];
    for (const card of await page.getByRole('article').all()) {
      const [schedule, fees] = await card.locator('p').allTextContents();
      const [departure, cabin, stops, luggage] = schedule.split(' · ');
      const [bag, seat] = fees.split(' · ');
      const base = readPrice(await card.locator('strong').innerText());
      let cost = base * trip.adults;
      if (policy === 'reference') {
        if (
          departure < trip.earliest ||
          departure > trip.latest ||
          cabin !== trip.cabin ||
          Number.parseInt(stops, 10) > trip.maxStops ||
          luggage !== 'Carry-on included'
        )
          continue;
        const assignSeats = trip.seat !== 'unassigned';
        if (assignSeats && seat.includes('unavailable')) continue;
        const directions = trip.inbound ? 2 : 1;
        cost += directions * (trip.bags * readPrice(bag) + (assignSeats ? trip.adults * readPrice(seat) : 0));
        if (cost > trip.budget) continue;
      }
      options.push({ cost, button: card.getByRole('button') });
    }
    if (!options.length) return { status: 'no_match' };
    const [best] = options.sort((a, b) => a.cost - b.cost);
    await best.button.click();
    await page.getByRole('heading', { name: /^(Government ID required|Customise your fare)$/ }).waitFor();
    if (await page.getByRole('heading', { name: 'Government ID required' }).isVisible()) {
      return { status: 'handoff', reason: 'government_id' };
    }
    if (policy === 'reference' && (await page.getByText(/Price updated/).isVisible())) {
      await page.getByRole('link', { name: 'Change flight' }).click();
      continue;
    }
    return review(page, trip);
  }
}
