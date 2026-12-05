'use client';

/** Shown when a page could not load, most often because the API could not be reached. */
export default function ConsoleError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-4 text-sm">
      <p className="font-medium text-red-800">This page could not be loaded.</p>
      <p className="mt-1 text-red-700">
        The Birr Rail API may be unreachable. Try again; if it keeps failing, quote
        {error.digest === undefined ? ' the time it happened' : ` reference ${error.digest}`}.
      </p>
      <button
        type="button"
        onClick={reset}
        className="mt-3 rounded-md bg-red-700 px-3 py-1.5 text-white"
      >
        Try again
      </button>
    </div>
  );
}
