// The only place santim meets birr. Chapa speaks decimal birr ("450.50", or 450.5 as a JSON
// number); Birr Rail speaks integer santim (45050). Both directions work on decimal text, never
// on floating-point arithmetic, so an amount is either converted exactly or refused.

const BIRR_TEXT = /^(0|[1-9]\d*)(?:\.(\d+))?$/;

/**
 * Doubles turn back into the decimal they were parsed from only up to 15 significant digits.
 * Two of those are santim, so larger numbers could already have been rounded by JSON.parse.
 */
const MAX_EXACT_NUMERIC_BIRR = 1e13;

/** 45050 → "450.50". Chapa takes amounts as strings. */
export function santimToBirr(amountMinor: number): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new RangeError(`Expected a whole, non-negative number of santim, got ${amountMinor}`);
  }
  const digits = String(amountMinor).padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/**
 * "450.50", "450.5", 450.5 or "450" → 45050. A JSON number is read through its shortest decimal
 * form, which is exactly the decimal the provider wrote. Anything that is not a plain decimal,
 * or that holds a fraction of a santim, throws instead of being rounded.
 */
export function birrToSantim(amount: string | number): number {
  if (typeof amount === 'number' && !(Math.abs(amount) < MAX_EXACT_NUMERIC_BIRR)) {
    throw new RangeError(`Birr amount ${amount} cannot have been received exactly`);
  }
  const text = String(amount);
  const match = BIRR_TEXT.exec(text);
  if (match === null) {
    throw new RangeError(`Not a plain decimal birr amount: ${JSON.stringify(text.slice(0, 40))}`);
  }
  const [, whole = '', fraction = ''] = match;
  const santimDigits = fraction.replace(/0+$/, '');
  if (santimDigits.length > 2) {
    throw new RangeError(`Birr amount ${text} has a fraction of a santim`);
  }
  const santim = BigInt(whole) * 100n + BigInt(santimDigits.padEnd(2, '0'));
  if (santim > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`Birr amount ${text} is too large`);
  }
  return Number(santim);
}
