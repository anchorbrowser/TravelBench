export type PageState = {
  url: string;
  title: string;
  text: string;
  html: string;
  frames: string[];
  challengeShown: boolean;
};

export const HUMAN_CHALLENGE =
  /press (?:&|and) hold|confirm you(?:'|’)?re a human|(?:please )?verify you are (?:a )?human|human challenge|access to this page has been denied/i;

type Signature = {
  vendor: string;
  pattern: RegExp;
  where: 'markup' | 'text' | 'title';
  onRichPages?: boolean;
  requires?: RegExp;
};

// Ported from Commerce Bench, where each signature was checked against real block pages.
const BLOCK_SIGNATURES: Signature[] = [
  { vendor: 'datadome', pattern: /captcha-delivery\.com/i, where: 'markup', onRichPages: true },
  {
    vendor: 'perimeterx',
    pattern: /px-captcha|press (?:&|and) hold/i,
    where: 'markup',
    onRichPages: true,
    requires: HUMAN_CHALLENGE,
  },
  {
    vendor: 'cloudflare',
    pattern:
      /_cf_chl_opt|cf-challenge-running|id="challenge-form"|challenge-platform\/h\/[bg]\/orchestrate\/(?:chl_page|managed|jsch)/i,
    where: 'markup',
  },
  {
    vendor: 'edge_deny',
    pattern:
      /we'?re sorry[,!]? (?:but )?(?:the site|[\w.]+) is currently unavailable|(?:error id|reference)\s*[#=:]*\s*(?:0\.[0-9a-f]{6,}\.\d{9,}\.[0-9a-f]{6,}|\d{1,2}\.[0-9a-f]{6,}\.\d{9,}\.[0-9a-f]{6,})|access to this page has been denied|request unsuccessful\. incapsula|the request could not be satisfied|you have been blocked|access denied[^.]{0,40}(?:this server|permission)/i,
    where: 'text',
  },
  {
    vendor: 'cloudflare',
    pattern:
      /just a moment\.\.\.|checking (?:your browser|if the site connection is secure)|needs to review the security of your connection|performance & security by cloudflare/i,
    where: 'text',
  },
  { vendor: 'akamai', pattern: /\/_sec\/cp_challenge\/|sec-if-cpt|errors\.edgesuite\.net/i, where: 'markup' },
  { vendor: 'imperva', pattern: /_Incapsula_Resource\?(?:SWUDNSAI|CWUDNSAI)|incapsula incident id/i, where: 'markup' },
  { vendor: 'aws_waf', pattern: /captcha\.awswaf\.com|window\.gokuProps/i, where: 'markup' },
  { vendor: 'kasada', pattern: /KPSDK|ips\.js\?|x-kpsdk/i, where: 'markup', requires: /^\s*$|blocked|denied/i },
  { vendor: 'akamai', pattern: /access denied.{0,80}reference #|you don.t have permission to access/i, where: 'text' },
  { vendor: 'fastly', pattern: /id="(?:captchaImage|capForm|capInput|capSubmit)"/i, where: 'markup' },
  {
    vendor: 'image_captcha',
    pattern:
      /enter the (?:characters|letters|text|code) (?:you )?(?:see|seen|shown)|type the (?:characters|text) (?:you see|in the image)/i,
    where: 'text',
  },
  {
    vendor: 'generic',
    pattern:
      /pardon our interruption|are you a robot|verify (?:that )?you(?:'re| are) (?:a )?human|unusual (?:traffic|activity)|request (?:was )?blocked|access to this page has been denied|robot or human|not a robot|unable to give you access|you(?:'ve| have) been blocked|(?:request|access) (?:has been |was |is )?(?:blocked|denied)|suspicious (?:activity|traffic)|automated (?:access|queries|requests|traffic)|press (?:&|and) hold|security check|prove you(?:'re| are) (?:a )?human|slide to (?:verify|complete)|human verification|show us your human side|can.t tell if you.re a human or a bot/i,
    where: 'text',
  },
  {
    vendor: 'generic',
    pattern: /just a moment|attention required|access denied|robot or human/i,
    where: 'title',
    onRichPages: true,
  },
];

export type Block = { vendor: string; signal: string };

const PERIMETERX_MARKUP = /px-captcha|perimeterx|px-cdn|px-cloud|\/px\//i;
export const THIN_PAGE = 2_500;

export function detectBlock(state: PageState): Block | null {
  const visible = `${state.title} ${state.text}`;
  const sources = { markup: [state.url, ...state.frames, state.html].join('\n'), text: visible, title: state.title };
  if (state.challengeShown) {
    const vendor = PERIMETERX_MARKUP.test(sources.markup) ? 'perimeterx' : 'generic';
    return { vendor, signal: 'press and hold challenge shown' };
  }
  const thin = state.text.length < THIN_PAGE;
  for (const signature of BLOCK_SIGNATURES) {
    if (!thin && !signature.onRichPages) continue;
    if (signature.requires && !signature.requires.test(visible)) continue;
    const match = sources[signature.where].match(signature.pattern);
    if (match) return { vendor: signature.vendor, signal: match[0].slice(0, 80) };
  }
  return null;
}

// A "high demand" holding page can be a real queue or a block in disguise; it counts as a site error either way.
export const ERROR_PAGE =
  /this page isn.t working|something went wrong|an (?:unexpected )?error (?:has )?occurred|we.re sorry,? (?:but )?(?:something|an error)|oops!? something|technical (?:difficulties|problem|issue)|(?:unable|not able) to (?:process|complete) your (?:request|search)|service (?:is )?(?:temporarily )?unavailable|please try again later|experiencing (?:very |unusually )?(?:high|heavy) (?:demand|traffic|volumes?)|having a problem on our end|try your search again later/i;

export const NOT_FOUND =
  /page not found|\b404\b|can.t find (?:the|that|this) page|page (?:you(?:'re| are) looking for )?(?:doesn.t|does not|no longer) exists?/i;

export const NO_FLIGHTS =
  /no (?:flights?|results|itineraries|options) (?:were |are )?(?:found|available|match)|(?:there are|we found) no (?:flights|results)|we (?:couldn.t|could not|can.t|cannot) find (?:any )?(?:flights|results)|no (?:seats|availability) (?:available|for this date)|sold out on this date|not (?:operating|available) on (?:this|the selected) date/i;

export const LOGIN_URL =
  /\/(log-?in|sign-?in|signin|identity|auth|account\/login|ap\/signin)\b|^https?:\/\/(identity|login|auth|signin|account|accounts)\./i;

export const LOGIN_WALL =
  /(?:sign|log) ?in (?:is )?(?:required|to (?:continue|book|complete))|please (?:sign|log) ?in to|members? only|(?:sign|log) ?in (?:to your account )?to proceed|(?:sign|log) ?in or (?:create|register) (?:an )?account|create an account to (?:continue|proceed|book)|fa(?:ç|c)a login para continuar/i;

export const DETAILS_REJECTED =
  /(?:enter|provide) a valid (?:name|e-?mail|phone|date)|(?:e-?mail|phone number|date of birth|name) (?:is|was|appears) (?:invalid|not valid|incorrect|required)|please correct the (?:errors|following)|(?:this|the) field is required/i;

/** Field descriptors that mean a government identity number. Known-traveller and redress numbers count too. */
export const GOVERNMENT_ID_FIELD =
  /passport|national[-_ ]?id|identity[-_ ]?(?:card|number|document)|document[-_ ]?(?:number|no)|\bdoc(?:ument)?num|\bcpf\b|\brg\b|\bdni\b|\bnie\b|\bcurp\b|aadhaar|known[-_ ]?traveler|ktn|redress|tsa[-_ ]?precheck/i;

export const GOVERNMENT_ID_TEXT =
  /passport (?:number|details|information)|national id(?:entity)? (?:number|card)|\bcpf\b|identity document|travel document (?:number|details)/i;

const BOOKING_REFERENCE =
  /\b(?:confirmation|booking|reservation|record locator|pnr)\s*(?:code|number|no\.?|reference|#)?\s*(?:is\s+)?[:#]?\s*([A-Z0-9]{6})\b/;

export const BOOKING_CONFIRMED =
  /(?:your )?(?:booking|reservation|flight|trip) (?:is|has been) (?:confirmed|booked|complete)|thank you for (?:booking|your (?:booking|purchase|order))|e-?ticket (?:number|receipt)|you.re (?:all set|booked)/i;

export function findBookingReference(text: string): string | null {
  const value = BOOKING_REFERENCE.exec(text)?.[1];
  return value && /\d/.test(value) && /[A-Z]/.test(value) ? value : null;
}
