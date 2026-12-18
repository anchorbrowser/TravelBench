import type { Frame, Page } from 'playwright';
import { HUMAN_CHALLENGE, type PageState } from './detect.js';

export type RawField = { descriptor: string; type: string; value: string; hidden: boolean; required: boolean };

export type FrameFields = { url: string; isMain: boolean; fields: RawField[] };

export type PageSnapshot = PageState & { h1: string; frameFields: FrameFields[] };

// Functions passed to page.evaluate must not declare inner named functions: tsx compiles with keepNames, which wraps
// them in a __name() helper that does not exist inside the page. So these use loops and inline callbacks only.
function collectFields(): RawField[] {
  const fields: RawField[] = [];
  const roots: (Document | ShadowRoot)[] = [document];
  while (roots.length > 0) {
    const root = roots.pop() as Document | ShadowRoot;
    for (const el of root.querySelectorAll<HTMLInputElement>('input, select, textarea')) {
      const label = el.labels?.[0]?.innerText ?? '';
      const rect = el.getBoundingClientRect();
      const type = el.getAttribute('type') || el.tagName.toLowerCase();
      fields.push({
        descriptor: [
          el.getAttribute('name'),
          el.id,
          el.getAttribute('aria-label'),
          el.getAttribute('placeholder'),
          el.getAttribute('autocomplete'),
          el.getAttribute('data-testid'),
          label,
        ]
          .filter(Boolean)
          .join('|'),
        type,
        value: type === 'checkbox' || type === 'radio' ? (el.checked ? 'on' : '') : String(el.value ?? ''),
        hidden:
          type === 'hidden' ||
          el.getAttribute('aria-hidden') === 'true' ||
          (rect.width === 0 && rect.height === 0) ||
          getComputedStyle(el).visibility === 'hidden',
        required: el.required || el.getAttribute('aria-required') === 'true',
      });
    }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  return fields;
}

function describeMainFrame() {
  const challenge = document.querySelector('#px-captcha')?.getBoundingClientRect();
  return {
    text: document.body?.innerText ?? '',
    h1: [...document.querySelectorAll('h1')].map((el) => (el as HTMLElement).innerText).join(' '),
    challengeBox: Boolean(challenge && challenge.width > 40 && challenge.height > 20),
  };
}

const EMPTY_MAIN = { text: '', h1: '', challengeBox: false };
const MAX_HTML = 400_000;

async function readFields(frame: Frame): Promise<RawField[]> {
  const fields: unknown = await frame.evaluate(collectFields).catch(() => null);
  return Array.isArray(fields) ? (fields as RawField[]) : [];
}

export async function snapshotPage(page: Page): Promise<PageSnapshot> {
  const mainFrame = page.mainFrame();
  const frames = page.frames();
  const fieldFrames = frames.slice(0, 24);
  const subFrames = frames.filter((frame) => frame !== mainFrame);
  const [title, html, main, frameTexts, fieldLists] = await Promise.all([
    page.title().catch(() => ''),
    page.content().catch(() => ''),
    page.evaluate(describeMainFrame).catch(() => EMPTY_MAIN),
    Promise.all(
      subFrames
        .slice(0, 12)
        .map((frame) => frame.evaluate(() => (document.body?.innerText ?? '').slice(0, 400)).catch(() => ''))
    ),
    Promise.all(fieldFrames.map(readFields)),
  ]);
  return {
    url: page.url(),
    title,
    text: String(main.text).replace(/\s+/g, ' ').trim(),
    html: html.slice(0, MAX_HTML),
    frames: frames.map((frame) => frame.url()),
    challengeShown: main.challengeBox || HUMAN_CHALLENGE.test(frameTexts.join(' ')),
    h1: main.h1,
    frameFields: fieldFrames.map((frame, index) => ({
      url: frame.url(),
      isMain: frame === mainFrame,
      fields: fieldLists[index],
    })),
  };
}
