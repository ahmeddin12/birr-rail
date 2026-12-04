import { describe, expect, it } from 'vitest';
import { CAPPED_LIST_MAX, toCappedList } from './capped-list.js';

const rows = (count: number) => Array.from({ length: count }, (_, index) => index);

describe('toCappedList', () => {
  it('returns every row when they fit, with has_more false', () => {
    expect(toCappedList(rows(CAPPED_LIST_MAX), String)).toEqual({
      object: 'list',
      data: rows(CAPPED_LIST_MAX).map(String),
      has_more: false,
    });
  });

  it('drops the extra row fetched to detect more, and says so', () => {
    const list = toCappedList(rows(CAPPED_LIST_MAX + 1), String);
    expect(list.data).toHaveLength(CAPPED_LIST_MAX);
    expect(list.data.at(-1)).toBe(String(CAPPED_LIST_MAX - 1));
    expect(list.has_more).toBe(true);
  });
});
