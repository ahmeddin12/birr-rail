import Link from 'next/link';

/**
 * Cursor pages go forward only: the cursor names the last row seen. "First page" starts over,
 * keeping the filters.
 */
export function Pager({
  nextHref,
  firstHref,
}: {
  nextHref: string | null;
  firstHref: string | null;
}) {
  if (nextHref === null && firstHref === null) return null;
  return (
    <nav className="mt-4 flex gap-4 text-sm" aria-label="Pages">
      {firstHref === null ? null : (
        <Link href={firstHref} className="text-slate-700 underline">
          ← First page
        </Link>
      )}
      {nextHref === null ? null : (
        <Link href={nextHref} className="text-slate-700 underline">
          Next page →
        </Link>
      )}
    </nav>
  );
}
