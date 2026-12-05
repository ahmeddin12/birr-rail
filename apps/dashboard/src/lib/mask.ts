const EMAIL = /([^\s@])[^\s@]*(@[^\s@]+\.[^\s@]+)/g;
const PHONE_LIKE = /^\+?[\d\s().-]+$/;
const MIN_PHONE_DIGITS = 7;

/**
 * Masks customer contacts in text the Console shows. Email addresses are masked wherever they
 * appear ("abebe@example.com" → "a***@example.com"). A phone number is masked when it is the
 * whole value ("+251 911 223 344" → "***3344"); digits inside longer text are left alone, since
 * they are far more often order numbers than phone numbers.
 */
export function maskContact(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (PHONE_LIKE.test(value.trim()) && digits.length >= MIN_PHONE_DIGITS) {
    return `***${digits.slice(-4)}`;
  }
  return value.replace(EMAIL, '$1***$2');
}
