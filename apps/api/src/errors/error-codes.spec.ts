import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HTTP_STATUS_ERRORS } from './api-exception.filter.js';

// docs/errors.md is the list merchants rely on: every code the API can send must be in it, and
// nothing in it may be a code the API no longer sends.

const REPO = resolve(import.meta.dirname, '../../../..');
const SOURCE = join(REPO, 'apps/api/src');
const SDK_SOURCE = join(REPO, 'packages/sdk/src');
const DOCS = readFileSync(join(REPO, 'docs/errors.md'), 'utf8');
const SDK_SECTION = '## Errors the SDK adds';

/** Every new ApiError(status, 'type', 'code', ...) with its code written out. */
const LITERAL_CALL = /new ApiError\(\s*[^,]+,\s*'[a-z_]+',\s*'([a-z_]+)'/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

/** The codes in the first column of the tables in a piece of the page. */
function documentedCodes(markdown: string): string[] {
  return [...markdown.matchAll(/^\| `([a-z_<>]+)`/gm)].map((match) => match[1] ?? '');
}

function apiCodes(): { codes: Set<string>; unreadable: string[] } {
  const codes = new Set<string>();
  const unreadable: string[] = [];
  for (const file of sourceFiles(SOURCE)) {
    const text = readFileSync(file, 'utf8');
    const calls = text.split('new ApiError(').length - 1;
    const literal = [...text.matchAll(LITERAL_CALL)].map((match) => match[1] ?? '');
    literal.forEach((code) => codes.add(code));
    // The exception filter builds its codes from HTTP_STATUS_ERRORS, read below.
    if (literal.length !== calls && !file.endsWith('api-exception.filter.ts')) {
      unreadable.push(relative(SOURCE, file));
    }
  }
  for (const mapped of Object.values(HTTP_STATUS_ERRORS)) {
    if (mapped !== undefined) codes.add(mapped.code);
  }
  return { codes, unreadable };
}

const CODES_SECTION = '## Error codes';
const apiPart = DOCS.slice(DOCS.indexOf(CODES_SECTION), DOCS.indexOf(SDK_SECTION));
const sdkPart = DOCS.slice(DOCS.indexOf(SDK_SECTION));

describe('docs/errors.md', () => {
  it('has the sections this test reads', () => {
    expect(DOCS.indexOf(CODES_SECTION)).toBeGreaterThan(-1);
    expect(DOCS.indexOf(SDK_SECTION)).toBeGreaterThan(DOCS.indexOf(CODES_SECTION));
  });

  it('can see every code the API sends: each new ApiError writes its code out', () => {
    expect(apiCodes().unreadable).toEqual([]);
  });

  it('documents every code the API sends', () => {
    const documented = new Set(documentedCodes(apiPart));
    const missing = [...apiCodes().codes].filter((code) => !documented.has(code));
    expect(missing).toEqual([]);
  });

  it('documents no code the API does not send', () => {
    const { codes } = apiCodes();
    const stale = documentedCodes(apiPart).filter(
      (code) => !codes.has(code) && code !== 'http_<status>',
    );
    expect(stale).toEqual([]);
  });

  it('documents the codes the SDK adds, each of which the SDK really uses', () => {
    const sdk = sourceFiles(SDK_SOURCE)
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    const codes = documentedCodes(sdkPart);
    expect(codes).toEqual(['timeout', 'connection_failed', 'unexpected_response']);
    for (const code of codes) expect(sdk).toContain(`'${code}'`);
  });
});
