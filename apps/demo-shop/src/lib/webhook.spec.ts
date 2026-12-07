import { type Payment, type WebhookEvent, WebhookSignatureError } from '@birr-rail/sdk';
import { describe, expect, it, vi } from 'vitest';
import type { DeliveryOutcome } from './orders';
import { type WebhookDeps, receiveWebhook } from './webhook';

const ORDER_ID = '7a1c2e9d-4b3f-4e8a-9c6d-2f1e0b9a8c7d';

const payment = (status: Payment['status']): Payment => ({
  id: '0b3f6a52-8d1e-4c4f-9a57-0f6f1f1d2e01',
  object: 'payment',
  status,
  amount_minor: 45_050,
  currency: 'ETB',
  provider: 'sandbox',
  provider_ref: null,
  merchant_reference: ORDER_ID,
  checkout_url: null,
  return_url: null,
  metadata: {},
  expires_at: null,
  created_at: '2026-12-05T09:00:00.000Z',
  updated_at: '2026-12-05T09:00:00.000Z',
});

const event = (type: WebhookEvent['type'], object: WebhookEvent['data']['object']) =>
  ({ id: `evt_${type}`, object: 'event', type, created_at: '', data: { object } }) as WebhookEvent;

const BODY = new TextEncoder().encode('{}');

function deps(delivered: WebhookEvent, now: Payment, handled = false) {
  const recordDelivery = vi.fn<WebhookDeps['store']['recordDelivery']>(() =>
    Promise.resolve<DeliveryOutcome>('applied'),
  );
  const retrievePayment = vi.fn(() => Promise.resolve(now));
  const value: WebhookDeps = {
    verify: () => delivered,
    retrievePayment,
    store: { wasHandled: () => Promise.resolve(handled), recordDelivery },
  };
  return { recordDelivery, retrievePayment, deps: value };
}

describe('receiveWebhook', () => {
  it('records a payment event with the payment as it is now, not as the event says', async () => {
    const stale = event('payment.pending', payment('pending'));
    const { deps: d, recordDelivery, retrievePayment } = deps(stale, payment('succeeded'));

    await expect(receiveWebhook(BODY, 'sig', d)).resolves.toEqual({
      status: 200,
      outcome: 'applied',
    });
    expect(retrievePayment).toHaveBeenCalledWith(payment('pending').id);
    expect(recordDelivery).toHaveBeenCalledWith(stale, payment('succeeded'));
  });

  it('does not read the payment for an event it already handled', async () => {
    const delivered = event('payment.succeeded', payment('succeeded'));
    const {
      deps: d,
      recordDelivery,
      retrievePayment,
    } = deps(delivered, payment('succeeded'), true);

    await receiveWebhook(BODY, 'sig', d);

    expect(retrievePayment).not.toHaveBeenCalled();
    expect(recordDelivery).toHaveBeenCalledWith(delivered, null);
  });

  it('records an event about something other than a payment without reading anything', async () => {
    const test = event('webhook.test', { object: 'webhook_test', message: 'hello' });
    const { deps: d, recordDelivery, retrievePayment } = deps(test, payment('pending'));

    await receiveWebhook(BODY, 'sig', d);

    expect(retrievePayment).not.toHaveBeenCalled();
    expect(recordDelivery).toHaveBeenCalledWith(test, null);
  });

  it('answers 400 to a delivery that is not genuine, and records nothing', async () => {
    const { deps: d, recordDelivery } = deps(
      event('webhook.test', payment('pending')),
      payment('pending'),
    );
    d.verify = () => {
      throw new WebhookSignatureError('The signature does not match.');
    };

    await expect(receiveWebhook(BODY, 'forged', d)).resolves.toEqual({
      status: 400,
      outcome: 'refused',
    });
    expect(recordDelivery).not.toHaveBeenCalled();
  });

  it('lets any other failure through, so the delivery is answered 500 and sent again', async () => {
    const { deps: d } = deps(
      event('payment.succeeded', payment('succeeded')),
      payment('succeeded'),
    );
    d.retrievePayment = () => Promise.reject(new Error('Birr Rail did not answer'));

    await expect(receiveWebhook(BODY, 'sig', d)).rejects.toThrow('did not answer');
  });
});
