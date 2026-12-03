import { z } from 'zod';
import { ApiError } from '../errors/api-error.js';

/**
 * Cursor (keyset) pagination: newest first, ordered by (timestamp, id). A cursor names the last
 * row of a page, so the next page starts strictly after it. Unlike offsets, rows created while a
 * client pages through are neither skipped nor repeated. The timestamp column must have
 * millisecond precision (timestamptz(3)), the precision a JavaScript Date carries.
 */

export const pageQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(200).optional(),
});

export type PageQuery = z.output<typeof pageQuerySchema>;

export interface Cursor {
  at: Date;
  id: string;
}

export interface Page<T> {
  object: 'list';
  data: T[];
  has_more: boolean;
  /** Pass as ?cursor= for the next page. Null on the last page. */
  next_cursor: string | null;
}

const cursorBody = z.tuple([z.iso.datetime(), z.uuid()]);

/** Opaque to clients: base64url of [timestamp, id]. */
export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([cursor.at.toISOString(), cursor.id])).toString('base64url');
}

export function decodeCursor(text: string): Cursor {
  try {
    const [at, id] = cursorBody.parse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
    return { at: new Date(at), id };
  } catch {
    throw new ApiError(400, 'invalid_request_error', 'invalid_cursor', 'The cursor is not valid.');
  }
}

/** The where clause for "strictly after this cursor", newest first. */
export function afterCursor(
  cursor: Cursor | null,
  timestampField: string,
): Record<string, unknown> {
  if (cursor === null) return {};
  return {
    OR: [
      { [timestampField]: { lt: cursor.at } },
      { [timestampField]: cursor.at, id: { lt: cursor.id } },
    ],
  };
}

/**
 * Builds a page from rows fetched with take: limit + 1. The extra row only says whether there
 * is more; it is not returned.
 */
export function toPage<Row, Item>(
  rows: Row[],
  limit: number,
  cursorOf: (row: Row) => Cursor,
  toItem: (row: Row) => Item,
): Page<Item> {
  const pageRows = rows.slice(0, limit);
  const last = pageRows.at(-1);
  const hasMore = rows.length > limit;
  return {
    object: 'list',
    data: pageRows.map(toItem),
    has_more: hasMore,
    next_cursor: hasMore && last !== undefined ? encodeCursor(cursorOf(last)) : null,
  };
}
