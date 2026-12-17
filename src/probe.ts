import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type BrowserMode, withBrowser } from './run.js';

export const sites = new Map([
  ['united.com', 'https://www.united.com/en/us/'],
  ['delta.com', 'https://www.delta.com/'],
  ['aa.com', 'https://www.aa.com/'],
  ['jetblue.com', 'https://www.jetblue.com/'],
  ['southwest.com', 'https://www.southwest.com/'],
  ['britishairways.com', 'https://www.britishairways.com/'],
  ['klm.com', 'https://www.klm.com/'],
  ['qantas.com', 'https://www.qantas.com/'],
  ['aircanada.com', 'https://www.aircanada.com/'],
  ['singaporeair.com', 'https://www.singaporeair.com/'],
  ['skyscanner.com', 'https://www.skyscanner.com/'],
  ['google.com', 'https://www.google.com/travel/flights?hl=en-GB'],
]);

export async function probe(url: string, browser: BrowserMode, out: string) {
  await withBrowser(browser, false, async (context) => {
    const page = context.pages()[0] ?? (await context.newPage());
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', (route) => {
      const request = route.request();
      if (!['GET', 'HEAD'].includes(request.method()) || !request.url().startsWith('https://')) return route.abort();
      return route.continue();
    });
    const checkedAt = new Date().toISOString();
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 }).catch(() => null);
    const field = (name: RegExp) =>
      page
        .getByRole('combobox', { name })
        .or(page.getByRole('textbox', { name }))
        .or(page.getByRole('button', { name }))
        .or(page.getByPlaceholder(name))
        .filter({ visible: true })
        .first();
    const controls = [field(/^(where )?(from|origin)\b/i), field(/^(where )?(to|destination)\b/i)];
    const ready =
      response?.ok() &&
      (await Promise.all(controls.map((control) => control.waitFor({ timeout: 5000 }))).then(
        () => true,
        () => false
      ));
    const result = {
      track: 'entry-only',
      url,
      checkedAt,
      browser,
      browserVersion: context.browser()?.version(),
      httpStatus: response?.status() ?? null,
      outcome: !response
        ? 'navigation_failed'
        : !response.ok()
          ? 'http_error'
          : ready
            ? 'search_controls_seen'
            : 'unconfirmed',
    };
    await writeFile(join(out, 'entry.json'), JSON.stringify(result, null, 2));
    await page.screenshot({ path: join(out, 'entry.png'), timeout: 5000 });
    console.log(`${result.outcome} · entry only, not scored · ${out}`);
  });
}
