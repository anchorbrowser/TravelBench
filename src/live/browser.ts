import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { readJson, sleep } from './util.js';

export type BrowserBackend = 'local' | 'cdp' | 'anchor';

export type BrowserHandle = {
  backend: BrowserBackend;
  /** The setup name used in results, such as local, anchor-stealth or anchor-mac. */
  setup: string;
  cdpUrl: string;
  sessionId?: string;
  /** The session started signed in with an Anchor identity. */
  signedIn?: boolean;
  close: () => Promise<void>;
  saveRecording?: (file: string) => Promise<boolean>;
};

export type BrowserOptions = {
  backend: BrowserBackend;
  headed?: boolean;
  cdpUrl?: string;
  domain?: string;
  anchorConfig?: string;
  anchorDomain?: boolean;
  recordings?: boolean;
  locale?: string;
  region?: string;
  /** An Anchor identity to sign the session in with before the agent starts. */
  identityId?: string;
};

const ANCHOR_API = 'https://api.anchorbrowser.io';
const RATE_LIMIT_TRIES = 10;
const RATE_LIMIT_WAIT_MS = 20_000;

export function setupName(options: Pick<BrowserOptions, 'backend' | 'anchorConfig'>): string {
  if (options.backend !== 'anchor') return options.backend;
  const file =
    options.anchorConfig
      ?.split(/[\\/]/)
      .pop()
      ?.replace(/\.json$/, '') ?? 'stealth';
  return `anchor-${file}`;
}

async function launchLocal(headed: boolean, locale = 'en-US'): Promise<BrowserHandle> {
  const profile = mkdtempSync(join(tmpdir(), 'travelbench-'));
  const args = [
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-search-engine-choice-screen',
    // Without these, Chromium on macOS asks for the "Chromium Safe Storage" keychain item. Never touch the keychain.
    '--use-mock-keychain',
    '--password-store=basic',
    `--lang=${locale}`,
    '--window-size=1440,900',
    ...(headed ? [] : ['--headless=new']),
    ...(process.env.TRAVELBENCH_CHROMIUM_ARGS?.split(' ').filter(Boolean) ?? []),
    'about:blank',
  ];
  // TRAVELBENCH_CHROMIUM points at another Chromium build, for example the system one inside a container.
  const executable = process.env.TRAVELBENCH_CHROMIUM || chromium.executablePath();
  const child: ChildProcess = spawn(executable, args, { stdio: 'ignore' });
  const close = async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(5_000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  };
  const portFile = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    if (existsSync(portFile)) {
      const [port, wsPath] = readFileSync(portFile, 'utf8').trim().split('\n');
      if (port && wsPath) return { backend: 'local', setup: 'local', cdpUrl: `ws://127.0.0.1:${port}${wsPath}`, close };
    }
    await sleep(100);
  }
  await close();
  throw new Error('Local Chromium did not open a debugging port. Run "pnpm exec playwright install chromium".');
}

type AnchorBody = {
  session?: Record<string, unknown>;
  browser?: Record<string, unknown>;
  identities?: { id: string }[];
};

const REGION_COUNTRY: Record<string, string> = { us: 'us', uk: 'gb', eu: 'nl', br: 'br' };

/** "country_code": "auto" sends the session out of the country the site serves, so a UK site sees a UK visitor. */
export function withCountry(config: AnchorBody, region = 'us'): AnchorBody {
  const proxy = config.session?.proxy as Record<string, unknown> | undefined;
  if (proxy?.country_code !== 'auto') return config;
  const country = REGION_COUNTRY[region] ?? 'us';
  return { ...config, session: { ...config.session, proxy: { ...proxy, country_code: country } } };
}

async function launchAnchor(options: BrowserOptions): Promise<BrowserHandle> {
  const apiKey = process.env.ANCHORBROWSER_API_KEY;
  if (!apiKey) throw new Error('The anchor backend needs ANCHORBROWSER_API_KEY in the environment.');
  const fileConfig = withCountry(
    options.anchorConfig ? readJson<AnchorBody>(options.anchorConfig) : {},
    options.region
  );
  // Mac sessions refuse identities, so a Mac run of a sign-in task runs as a guest.
  const identity = fileConfig.session?.hardware === 'mac' ? undefined : options.identityId;
  const config = identity ? { ...fileConfig, identities: [{ id: identity }] } : fileConfig;
  const { domain, anchorDomain = true } = options;
  // session.domain lets Anchor apply its stored settings for that site on top of the file.
  const withDomain = domain && anchorDomain ? { ...config, session: { ...config.session, domain } } : config;
  const headers = { 'anchor-api-key': apiKey, 'content-type': 'application/json' };
  const create = (body: unknown) =>
    fetch(`${ANCHOR_API}/v1/sessions`, { method: 'POST', headers, body: JSON.stringify(body) });
  const createWithRetry = async (body: unknown) => {
    let answer = await create(body);
    // 429: the plan's session limit. 503: no machine is free right now, which Mac hardware answers under load.
    for (let tries = 1; (answer.status === 429 || answer.status === 503) && tries < RATE_LIMIT_TRIES; tries++) {
      await sleep(RATE_LIMIT_WAIT_MS);
      answer = await create(body);
    }
    return answer;
  };
  let response = await createWithRetry(withDomain);
  if (response.status === 400 && withDomain !== config) response = await createWithRetry(config);
  if (!response.ok) throw new Error(`Anchor session creation failed with HTTP ${response.status}`);
  const payload = (await response.json()) as { data?: { id?: string; cdp_url?: string } };
  const id = payload.data?.id;
  const cdpUrl = payload.data?.cdp_url;
  if (!id || !cdpUrl) throw new Error('Anchor session response had no id or cdp_url');
  return {
    backend: 'anchor',
    setup: setupName(options),
    cdpUrl,
    sessionId: id,
    signedIn: Boolean(identity),
    close: async () => {
      await fetch(`${ANCHOR_API}/v1/sessions/${id}`, { method: 'DELETE', headers }).catch(() => undefined);
    },
    saveRecording: (file) => downloadRecording(id, file, 150_000),
  };
}

/** Fetches an Anchor session recording once it is ready. Recordings appear a little after the session ends. */
export async function downloadRecording(sessionId: string, file: string, waitMs: number): Promise<boolean> {
  const apiKey = process.env.ANCHORBROWSER_API_KEY;
  if (!apiKey) return false;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const answer = await fetch(`${ANCHOR_API}/v1/sessions/${sessionId}/recordings/primary/fetch`, {
      headers: { 'anchor-api-key': apiKey },
    }).catch(() => null);
    if (answer?.ok && /video|octet-stream/.test(answer.headers.get('content-type') ?? '')) {
      const bytes = Buffer.from(await answer.arrayBuffer());
      if (bytes.length > 10_000) {
        writeFileSync(file, bytes);
        return true;
      }
    }
    await sleep(6_000);
  }
  return false;
}

export async function openBrowser(options: BrowserOptions): Promise<BrowserHandle> {
  if (options.backend === 'anchor') return launchAnchor(options);
  if (options.backend === 'cdp') {
    if (!options.cdpUrl) throw new Error('The cdp backend needs --cdp-url or TRAVELBENCH_CDP_URL.');
    return { backend: 'cdp', setup: 'cdp', cdpUrl: options.cdpUrl, close: async () => undefined };
  }
  return launchLocal(options.headed ?? false, options.locale);
}
