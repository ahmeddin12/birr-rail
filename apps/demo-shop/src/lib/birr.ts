/** 45050 santim → "450.50 birr", 1200000 → "12,000.00 birr". On the digits: never a float. */
export function formatBirr(amountMinor: number): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new RangeError(`Expected a whole, non-negative number of santim, got ${amountMinor}`);
  }
  const digits = String(amountMinor).padStart(3, '0');
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ',');
  return `${whole}.${digits.slice(-2)} birr`;
}
