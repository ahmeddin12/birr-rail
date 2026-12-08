// Scenario B: a burst of 1000 signed provider webhooks as fast as they can be sent, 200 of them
// duplicates of earlier ones. Each names one of 200 payments that the customer has already paid
// at the Sandbox without the Sandbox telling Birr Rail (never_confirms), so every distinct event
// leads to real work: verify with the provider, move the payment, write the ledger and outbox.
// Run through infra/load/run.mjs, which starts Birr Rail on a fresh database first.
import { check } from 'k6';
import crypto from 'k6/crypto';
import exec from 'k6/execution';
import http from 'k6/http';

const BASE_URL = __ENV.BASE_URL;
const PAYMENTS = 200;
const DISTINCT_EVENTS = 800;
const DELIVERIES = 1_000;

export const options = {
  scenarios: {
    burst: {
      executor: 'shared-iterations',
      iterations: DELIVERIES,
      vus: 50,
      maxDuration: '5m',
    },
  },
  setupTimeout: '5m',
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
    // Named, so the summary reports the deliveries on their own, without the setup requests.
    'http_req_duration{name:POST /v1/webhooks/sandbox}': ['p(95)<5000'],
    'http_reqs{name:POST /v1/webhooks/sandbox}': ['count>0'],
    'iteration_duration{scenario:burst}': ['max<60000'],
  },
};

/** 200 payments, each paid at the Sandbox checkout with no webhook sent. */
export function setup() {
  const paymentIds = [];
  for (let i = 0; i < PAYMENTS; i += 1) {
    const created = http.post(
      `${BASE_URL}/v1/payments`,
      JSON.stringify({ amount_minor: 45_050, metadata: { sandbox_behavior: 'never_confirms' } }),
      {
        headers: {
          Authorization: `Bearer ${__ENV.API_KEY}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `burst-setup-${i}-${Date.now()}`,
        },
        tags: { name: 'setup' },
      },
    );
    const id = created.json('id');
    // The customer pays. The checkout page answers with a redirect to its result page.
    http.post(`${BASE_URL}/sandbox/checkout/${id}/pay`, null, {
      redirects: 0,
      tags: { name: 'setup' },
    });
    paymentIds.push(id);
  }
  return { paymentIds };
}

export default function ({ paymentIds }) {
  // Iterations 0-799 are distinct events, four per payment; 800-999 resend 200 of them. Counted
  // across the whole test: __ITER would count each virtual user's iterations on their own.
  const iteration = exec.scenario.iterationInTest;
  const index = iteration < DISTINCT_EVENTS ? iteration : (iteration - DISTINCT_EVENTS) * 4;
  const event = {
    id: `sbx_evt_burst_${index}`,
    type: 'charge.succeeded',
    created_at: '2026-12-07T09:00:00.000Z',
    data: { tx_ref: paymentIds[index % PAYMENTS], status: 'succeeded' },
  };
  const body = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = crypto.hmac('sha256', __ENV.SANDBOX_SECRET, `${timestamp}.${body}`, 'hex');

  const response = http.post(`${BASE_URL}/v1/webhooks/sandbox`, body, {
    headers: {
      'Content-Type': 'application/json',
      'Birr-Rail-Sandbox-Signature': `t=${timestamp},v1=${digest}`,
    },
    tags: { name: 'POST /v1/webhooks/sandbox' },
  });
  check(response, { 'accepted (200)': (r) => r.status === 200 });
}
