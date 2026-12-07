// Customers' emails and phone numbers must not reach the logs. The API never logs bodies, but it
// does log request URLs, and a merchant may filter payments by a reference that is an email or a
// phone number (?merchant_reference=...). These mask them there.

const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
/** A whole value that looks like a phone number: 9 to 15 digits, maybe +, spaces or dashes. */
const PHONE = /^\+?\d[\d\s-]{7,18}\d$/;

/** abebe@example.com → a***@example.com; a phone number → its last two digits only. */
export function maskContact(value: string): string {
  if (PHONE.test(value) && value.replace(/\D/g, '').length >= 9) {
    return `***${value.slice(-2)}`;
  }
  return value.replace(EMAIL, '$1***@$2');
}

/** The URL with every query value masked; the path holds only ids and stays as it is. */
export function maskUrl(url: string): string {
  const query = url.indexOf('?');
  if (query === -1) return url;
  const params = new URLSearchParams(url.slice(query + 1));
  const masked = new URLSearchParams();
  for (const [name, value] of params) masked.append(name, maskContact(value));
  return `${url.slice(0, query)}?${masked.toString()}`;
}
