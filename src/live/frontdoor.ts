import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { type BrowserHandle, type BrowserOptions, openBrowser, setupName } from './browser.js';
import { detectBlock, ERROR_PAGE, THIN_PAGE } from './detect.js';
import { type PageSnapshot, snapshotPage } from './snapshot.js';
import type { LiveTask } from './tasks.js';
import { describeError, nowIso, pool, sleep, withoutQuery } from './util.js';

export type FrontDoorRecord = {
  site: string;
  setup: string;
  checked_at: string;
  result: string;
  detail: string;
  final_url: string | null;
  screenshot: string | null;
};

const SETTLE_MS = 8_000;
const MAX_WAIT_MS = 25_000;

function classifyStartPage(snapshot: PageSnapshot): Pick<FrontDoorRecord, 'result' | 'detail'> {
  if (snapshot.url.startsWith('chrome-error://') || /^(?:about:blank)?$/.test(snapshot.url)) {
    // Chrome's own error page (DNS, TLS, connection refused) is long enough to look like a real page.
    return { result: 'network_error', detail: snapshot.text.slice(0, 80) };
  }
  const block = detectBlock(snapshot);
  if (block) {
    const result = block.vendor === 'image_captcha' ? 'captcha_required' : `bot_detected:${block.vendor}`;
    return { result, detail: block.signal };
  }
  const title = snapshot.title.slice(0, 80);
  if (snapshot.text.length < THIN_PAGE && ERROR_PAGE.test(snapshot.text)) {
    return { result: 'site_error', detail: title };
  }
  if (snapshot.text.length < 200) return { result: 'blank_page', detail: title };
  return { result: 'opened', detail: title };
}

/** Opens each start page once in a fresh browser, with no agent, and records whether it let the browser in. */
export async function frontDoor(options: {
  tasks: LiveTask[];
  browser: BrowserOptions;
  outDir: string;
  concurrency: number;
}): Promise<FrontDoorRecord[]> {
  const setup = setupName(options.browser);
  const shots = join(options.outDir, 'front-door', setup);
  mkdirSync(shots, { recursive: true });
  return pool(options.tasks, options.concurrency, async (task) => {
    const record: FrontDoorRecord = {
      site: task.id,
      setup,
      checked_at: nowIso(),
      result: 'harness_error',
      detail: '',
      final_url: null,
      screenshot: null,
    };
    let handle: BrowserHandle | null = null;
    try {
      handle = await openBrowser({ ...options.browser, domain: task.site, region: task.region, recordings: false });
      const browser = await chromium.connectOverCDP(handle.cdpUrl, { timeout: 30_000 });
      try {
        const context = browser.contexts()[0];
        const page = context.pages()[0] ?? (await context.newPage());
        await page.goto(task.start_url, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => undefined);
        await sleep(SETTLE_MS);
        // Heavy start pages render late. Keep looking until the page has text or shows a wall, up to MAX_WAIT_MS.
        let snapshot = await snapshotPage(page);
        let waited = SETTLE_MS;
        while (waited < MAX_WAIT_MS && snapshot.text.length < 200 && !detectBlock(snapshot)) {
          await sleep(2_500);
          waited += 2_500;
          snapshot = await snapshotPage(page);
        }
        const { result, detail } = classifyStartPage(snapshot);
        record.final_url = withoutQuery(snapshot.url);
        record.result = result;
        record.detail = detail;
        const file = join(shots, `${task.id}.png`);
        await page.screenshot({ path: file, timeout: 15_000 }).then(
          () => {
            record.screenshot = join('front-door', setup, `${task.id}.png`);
          },
          () => undefined
        );
      } finally {
        await browser.close().catch(() => undefined);
      }
    } catch (error) {
      record.detail = describeError(error);
    } finally {
      await handle?.close().catch(() => undefined);
    }
    appendFileSync(join(options.outDir, 'front-door.jsonl'), `${JSON.stringify(record)}\n`);
    console.log(`front door · ${setup} · ${task.id} · ${record.result}`);
    return record;
  });
}

export function writeFrontDoorSummary(outDir: string, records: FrontDoorRecord[]) {
  writeFileSync(join(outDir, 'front-door.json'), `${JSON.stringify(records, null, 2)}\n`);
}
