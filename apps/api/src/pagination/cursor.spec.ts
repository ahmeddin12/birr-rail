import { describe, expect, it } from 'vitest';
import { ApiError } from '../errors/api-error.js';
import { afterCursor, decodeCursor, encodeCursor, pageQuerySchema, toPage } from './cursor.js';

const cursor = {
  at: new Date('2027-01-15T08:00:00.123Z'),
  id: '7d1f6f6e-3a4b-4c5d-8e9f-0a1b2c3d4e5f',
};

describe('cursors', () => {
  it('round-trip exactly, to the millisecond', () => {
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it('are opaque url-safe text', () => {
    expect(encodeCursor(cursor)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each([
    ['garbage', 'not-a-cursor'],
    ['JSON of the wrong shape', Buffer.from('{"a":1}').toString('base64url')],
    ['a bad date', Buffer.from(JSON.stringify(['yesterday', cursor.id])).toString('base64url')],
    ['a bad id', Buffer.from(JSON.stringify([cursor.at.toISOString(), 'x'])).toString('base64url')],
  ])('refuse %s with a 400 invalid_cursor', (_case, text) => {
    expect(() => decodeCursor(text)).toThrow(
      expect.objectContaining({ status: 400, code: 'invalid_cursor' }) as ApiError,
    );
  });

  it('select rows strictly after the cursor, breaking timestamp ties by id', () => {
    expect(afterCursor(cursor, 'startedAt')).toEqual({
      OR: [{ startedAt: { lt: cursor.at } }, { startedAt: cursor.at, id: { lt: cursor.id } }],
    });
    expect(afterCursor(null, 'startedAt')).toEqual({});
  });
});

describe('toPage', () => {
  const rows = [1, 2, 3].map((n) => ({
    n,
    at: new Date(n * 1000),
    id: `00000000-0000-4000-8000-00000000000${n}`,
  }));
  const page = (fetched: typeof rows, limit: number) =>
    toPage(
      fetched,
      limit,
      (row) => ({ at: row.at, id: row.id }),
      (row) => row.n,
    );

  it('returns limit rows and a cursor to the last one when there are more', () => {
    const result = page(rows, 2);
    expect(result).toMatchObject({ object: 'list', data: [1, 2], has_more: true });
    expect(decodeCursor(result.next_cursor ?? '')).toEqual({ at: rows[1]?.at, id: rows[1]?.id });
  });

  it('has no cursor on the last page', () => {
    expect(page(rows, 3)).toEqual({
      object: 'list',
      data: [1, 2, 3],
      has_more: false,
      next_cursor: null,
    });
  });
});

describe('pageQuerySchema', () => {
  it('defaults the limit to 20 and coerces it from the query string', () => {
    expect(pageQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(pageQuerySchema.parse({ limit: '5' })).toEqual({ limit: 5 });
  });

  it.each([{ limit: '0' }, { limit: '101' }, { limit: '2.5' }, { offset: '10' }])(
    'rejects %j',
    (query) => {
      expect(pageQuerySchema.safeParse(query).success).toBe(false);
    },
  );
});
