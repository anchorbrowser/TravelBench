import { chromium } from 'playwright';
import type { Mission } from '../src/grader.js';
import { shop } from './shopper.js';

let input = '';
for await (const chunk of process.stdin) input += chunk;
const mission: Mission = JSON.parse(input);
const browser = await chromium.connectOverCDP(mission.browser.cdp_url);
try {
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((tab) => tab.url() === mission.start_url);
  if (!page) throw new Error('TravelBench tab not found');
  const result = await shop(page, mission.trip, 'reference', mission.phase);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} finally {
  await browser.close();
}
