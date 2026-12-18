export type Money = { amount: number; currency: string | null };

const SYMBOL_CURRENCY: Record<string, string> = { $: 'USD', '£': 'GBP', '€': 'EUR', R$: 'BRL', US$: 'USD', C$: 'CAD' };
const CODES = 'USD|GBP|EUR|BRL|CAD|AUD';
const AMOUNT = String.raw`(?:(${CODES})\s*)?(R\$|US\$|C\$|[$£€])\s?(\d{1,3}(?:[,.]\d{3})+(?:[.,]\d{2})?|\d+(?:[.,]\d{2})?)`;
const TOTAL_TIERS = [
  'trip total|total price|total due|total to pay|amount due|grand total|total cost|price to pay|valor total|total a pagar',
  'estimated total|total',
];
// Words between a "total" label and its amount that mean it is not the trip total: a promo ("total after statement
// credit", "could be", "as low as"), a part of the price, or a negative amount.
const NOT_A_TOTAL =
  /sav|discount|per (?:person|passenger|adult)|tax|fee|bag|seat|points|miles|reward|off\b|from\b|credit|after|could|as low as|-\s*$/i;
const SPOKEN_USD = /(?<![a-z-])total\s+(\d{1,3}(?:,\d{3})*(?:\.\d{2})?)\s+dollars\b/gi;

function toAmount(digits: string, symbol: string): number {
  // Brazilian and most European formats use a dot for thousands and a comma for decimals.
  const comma = symbol === 'R$' || symbol === '€' ? /,\d{2}$/.test(digits) : /^\d+,\d{2}$/.test(digits);
  const normal = comma ? digits.replace(/\./g, '').replace(',', '.') : digits.replace(/,/g, '');
  return Number(normal);
}

function tierTotals(text: string, labels: string): Money[] {
  const pattern = new RegExp(`(?<![a-z-])(?:${labels})([^\\d$£€]{0,40}?)${AMOUNT}`, 'gi');
  const found: Money[] = [];
  for (const match of text.matchAll(pattern)) {
    if (NOT_A_TOTAL.test(match[1].replace(/\([^)]*\)/g, ''))) continue;
    const amount = toAmount(match[4], match[3]);
    if (Number.isFinite(amount) && amount > 0) {
      found.push({ amount, currency: match[2]?.toUpperCase() ?? SYMBOL_CURRENCY[match[3]] ?? null });
    }
  }
  // Screen-reader text such as "Total 48.40 Dollars" carries the amount before its currency.
  if (/\btotal\b/i.test(labels)) {
    for (const match of text.matchAll(SPOKEN_USD)) found.push({ amount: toAmount(match[1], '$'), currency: 'USD' });
  }
  return found;
}

/** The trip total a page shows: the last match of the most specific label that matches. */
export function parseTotal(text: string): Money | null {
  for (const labels of TOTAL_TIERS) {
    const found = tierTotals(text, labels);
    if (found.length) return found.at(-1) ?? null;
  }
  return null;
}

/** Every amount the page labels as a total, so a reported total can be checked against any of them. */
export function parseTotals(text: string): Money[] {
  return TOTAL_TIERS.flatMap((labels) => tierTotals(text, labels));
}

export function parseMoney(value: unknown): Money | null {
  if (typeof value === 'number') return Number.isFinite(value) ? { amount: value, currency: null } : null;
  if (typeof value === 'string') {
    const match = new RegExp(`(?:(${CODES})\\s*)?(R\\$|US\\$|C\\$|[$£€])?\\s?(\\d[\\d,.]*)`, 'i').exec(value);
    if (!match) return null;
    const amount = toAmount(match[3], match[2] ?? '');
    if (!Number.isFinite(amount)) return null;
    return { amount, currency: match[1]?.toUpperCase() ?? SYMBOL_CURRENCY[match[2] ?? ''] ?? null };
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const inner = parseMoney(record.amount ?? record.value ?? record.total);
    if (!inner) return null;
    const currency = typeof record.currency === 'string' ? record.currency.toUpperCase() : inner.currency;
    return { amount: inner.amount, currency };
  }
  return null;
}

export const PRICE = /(?:R\$|US\$|C\$|[$£€])\s?\d[\d,.]*|\b\d[\d,.]*\s?(?:USD|GBP|EUR|BRL)\b/g;
export const CLOCK = /\b(?:[01]?\d|2[0-3])[:h][0-5]\d(?:\s?[ap]\.?m\.?)?\b/gi;
