/**
 * A list that belongs to one resource and stays short by nature, such as a payment's status
 * history or its refunds. Returned whole, up to a cap, without a cursor; has_more says the cap
 * cut it short. Lists that grow without bound (payments, events) use cursor pages instead.
 */
export interface CappedList<T> {
  object: 'list';
  data: T[];
  has_more: boolean;
}

export const CAPPED_LIST_MAX = 100;

/** Builds the list from rows fetched with take: CAPPED_LIST_MAX + 1. */
export function toCappedList<Row, Item>(rows: Row[], toItem: (row: Row) => Item): CappedList<Item> {
  return {
    object: 'list',
    data: rows.slice(0, CAPPED_LIST_MAX).map(toItem),
    has_more: rows.length > CAPPED_LIST_MAX,
  };
}
