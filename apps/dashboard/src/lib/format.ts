import { santimToBirr } from '@birr-rail/shared';

/**
 * 123456789 santim → "ETB 1,234,567.89". santimToBirr() makes the birr text, exactly; this only
 * adds thousands separators to its digits. No floating-point arithmetic touches the amount.
 */
export function formatAmount(amountMinor: number, currency = 'ETB'): string {
  const [whole = '0', fraction = '00'] = santimToBirr(amountMinor).split('.');
  return `${currency} ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`;
}

/** The Console shows times in Ethiopia's zone (EAT, UTC+3), whatever zone its server runs in. */
export const TIME_ZONE = 'Africa/Addis_Ababa';

const dateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** "04 Dec 2026, 15:30:12 EAT". */
export function formatDateTime(iso: string): string {
  return `${dateTime.format(new Date(iso))} EAT`;
}

/** The first 8 characters of an id, for tables. Links and titles keep the whole id. */
export function shortId(id: string): string {
  return id.replace(/^evt_/, '').slice(0, 8);
}
