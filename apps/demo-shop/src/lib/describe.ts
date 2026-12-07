import type { Delivery } from './orders';

/** What the shop did with one delivery, in words. */
export function describeDelivery(delivery: Delivery): string {
  const status = delivery.paymentStatus ?? 'unknown';
  switch (delivery.outcome) {
    case 'applied':
      return `Applied: the payment is ${status}.`;
    case 'up_to_date':
      return `Changed nothing: the order already knew the payment is ${status}. A late or repeated status.`;
    case 'duplicate':
      return 'Ignored: this event was already handled. A redelivery.';
    case 'unknown_order':
      return 'Ignored: not about an order of this shop.';
    case 'ignored':
      return 'Ignored: not about a payment.';
  }
}

/** A time as people in Ethiopia read it. */
export function formatTime(time: Date): string {
  return time.toLocaleString('en-GB', {
    timeZone: 'Africa/Addis_Ababa',
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
}
