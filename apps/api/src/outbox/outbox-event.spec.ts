import { describe, expect, it } from 'vitest';
import type { Payment, Refund } from '../generated/prisma/client.js';
import { paymentStatusEvent, refundStatusEvent, type WebhookEventBody } from './outbox-event.js';

const at = new Date('2026-12-05T09:00:00.000Z');

const payment = (status: Payment['status']): Payment => ({
  id: '0b3f6a52-8d1e-4c4f-9a57-0f6f1f1d2e01',
  merchantId: '5d2b8f0e-1c3a-4e7b-8f6d-2a9c0b1e3f45',
  status,
  amountMinor: 45_050n,
  provider: 'sandbox',
  providerRef: null,
  merchantReference: 'order-1042',
  checkoutUrl: null,
  returnUrl: null,
  metadata: {},
  version: 2,
  expiresAt: null,
  createdAt: at,
  updatedAt: at,
});

const refund = (status: Refund['status']): Refund => ({
  id: '8e1d2c3b-4a59-4f6e-8d7c-1b2a3c4d5e6f',
  merchantId: '5d2b8f0e-1c3a-4e7b-8f6d-2a9c0b1e3f45',
  paymentId: '0b3f6a52-8d1e-4c4f-9a57-0f6f1f1d2e01',
  status,
  amountMinor: 1_000n,
  reason: null,
  failureCode: null,
  createdAt: at,
  updatedAt: at,
});

describe('paymentStatusEvent', () => {
  it('announces the new status with the payment as it is now, under a public event id', () => {
    const row = paymentStatusEvent(payment('succeeded'));
    const body = row.payload as unknown as WebhookEventBody;
    expect(row.type).toBe('payment.succeeded');
    expect(body).toMatchObject({
      id: `evt_${row.id ?? ''}`,
      object: 'event',
      type: 'payment.succeeded',
      created_at: at.toISOString(),
      data: { object: { object: 'payment', status: 'succeeded', amount_minor: 45_050 } },
    });
  });

  it('refuses to announce created: it is where a payment starts, not a change', () => {
    expect(() => paymentStatusEvent(payment('created'))).toThrow(/never announced/);
  });
});

describe('refundStatusEvent', () => {
  it('announces a settled refund', () => {
    expect(refundStatusEvent(refund('failed')).type).toBe('refund.failed');
  });

  it('refuses to announce a pending refund', () => {
    expect(() => refundStatusEvent(refund('pending'))).toThrow(/once it settles/);
  });
});
