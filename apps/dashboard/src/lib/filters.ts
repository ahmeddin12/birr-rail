import { PAYMENT_STATUSES, type PaymentQuery } from './api-types';

/** Next's page query values: one, several, or absent. */
export type SearchParams = Record<string, string | string[] | undefined>;

/** The first value of a query parameter, trimmed; undefined when absent or empty. */
export function single(value: string | string[] | undefined): string | undefined {
  const first = (Array.isArray(value) ? value[0] : value)?.trim();
  return first === undefined || first === '' ? undefined : first;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Days are Ethiopian days: they start at midnight in Addis Ababa, UTC+3 all year. */
const EAT_OFFSET = '+03:00';

/** True for a real calendar day written YYYY-MM-DD. */
export function isDay(value: string): boolean {
  const match = DAY.exec(value);
  if (match === null) return false;
  const [, year = '', month = '', day = ''] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.toISOString().slice(0, 10) === value;
}

/** The day after a YYYY-MM-DD day. */
export function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** The payment filters as the page form shows them. */
export interface PaymentSearch {
  status: string | undefined;
  /** First day, YYYY-MM-DD, inclusive. */
  from: string | undefined;
  /** Last day, YYYY-MM-DD, inclusive. */
  to: string | undefined;
  reference: string | undefined;
  cursor: string | undefined;
}

/**
 * Reads the payment filters from the page's query string. Values that are not valid are
 * dropped and reported, so a hand-edited URL shows a message instead of an error page.
 */
export function readPaymentSearch(params: SearchParams): {
  search: PaymentSearch;
  problems: string[];
} {
  const problems: string[] = [];
  const status = single(params.status);
  const from = single(params.from);
  const to = single(params.to);
  const search: PaymentSearch = {
    status:
      status !== undefined && (PAYMENT_STATUSES as readonly string[]).includes(status)
        ? status
        : undefined,
    from: from !== undefined && isDay(from) ? from : undefined,
    to: to !== undefined && isDay(to) ? to : undefined,
    reference: single(params.reference),
    cursor: single(params.cursor),
  };
  if (status !== undefined && search.status === undefined)
    problems.push(`Unknown status "${status}".`);
  if (from !== undefined && search.from === undefined) problems.push(`"${from}" is not a date.`);
  if (to !== undefined && search.to === undefined) problems.push(`"${to}" is not a date.`);
  if (search.from !== undefined && search.to !== undefined && search.from > search.to) {
    problems.push('The first day is after the last day, so the last day was ignored.');
    search.to = undefined;
  }
  return { search, problems };
}

/** The API query for the filters: whole days in Addis Ababa time, the last day included. */
export function toPaymentQuery(search: PaymentSearch): PaymentQuery {
  return {
    status: search.status,
    created_from: search.from === undefined ? undefined : `${search.from}T00:00:00${EAT_OFFSET}`,
    created_to: search.to === undefined ? undefined : `${nextDay(search.to)}T00:00:00${EAT_OFFSET}`,
    merchant_reference: search.reference,
    cursor: search.cursor,
  };
}

/** A link to a Console path with the given query values; unset values are left out. */
export function hrefWith(path: string, params: Record<string, string | undefined>): string {
  const set = Object.entries(params).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== '',
  );
  return set.length === 0 ? path : `${path}?${new URLSearchParams(set).toString()}`;
}

const CONSOLE_PATH = /^\/(?!\/)[\w\-/]*(\?[\w\-.=&%]*)?$/;

/**
 * Where to go after an action, taken from the form. Only a path on the Console itself: a full
 * URL or "//other.site" would make the Console an open redirect.
 */
export function safeReturnTo(value: FormDataEntryValue | null, fallback: string): string {
  return typeof value === 'string' && CONSOLE_PATH.test(value) ? value : fallback;
}
