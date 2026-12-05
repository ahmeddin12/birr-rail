import { retryEvent } from '@/app/(console)/deliveries/actions';
import type { DeliveryStatus } from '@/lib/api-types';

/** Shown only for events the API will retry: dead ones, and ones that had nowhere to go. */
export function RetryButton({
  eventId,
  status,
  returnTo,
}: {
  eventId: string;
  status: DeliveryStatus;
  returnTo: string;
}) {
  if (status !== 'dead' && status !== 'no_endpoint') return null;
  return (
    <form action={retryEvent}>
      <input type="hidden" name="event_id" value={eventId} />
      <input type="hidden" name="return_to" value={returnTo} />
      <button
        type="submit"
        className="rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-700"
      >
        Retry
      </button>
    </form>
  );
}
