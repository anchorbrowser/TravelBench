/**
 * Makes the picture a shared link to the results page shows. Writes the card from published/live/ as
 * site/og.html and takes site/og.png, a 1200 by 630 picture of it. Run it after `pnpm publish:live`.
 * Needs the browser from `pnpm exec playwright install chromium`, or TRAVELBENCH_CHROME set to the path of a
 * Chrome or Chromium that is already installed. The card loads its fonts from Google Fonts.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { socialCard } from '../site/live.js';

const site = join(import.meta.dirname, '..', 'site');
writeFileSync(join(site, 'og.html'), socialCard());
const browser = await chromium.launch({ executablePath: process.env.TRAVELBENCH_CHROME || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(join(site, 'og.html')).href, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(site, 'og.png') });
  console.log('site/og.html and site/og.png written');
} finally {
  await browser.close();
}
