// Scenario A: payments created at a steady rate, with 10% of requests reusing a key the same
// client already sent, as a client retrying would. Every reuse must get the first payment back.
// Run through infra/load/run.mjs, which starts Birr Rail on a fresh database first.
import { check } from 'k6';
import http from 'k6/http';
import { Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL;
const HEADERS = {
  Authorization: `Bearer ${__ENV.API_KEY}`,
  'Content-Type': 'application/json',
};

const WARM_UP = '30s';

export const options = {
  scenarios: {
    // A gentle start, so the numbers below are the steady state, not a cold process catching up.
    warm_up: {
      executor: 'constant-arrival-rate',
      rate: 10,
      timeUnit: '1s',
      duration: WARM_UP,
      preAllocatedVUs: 10,
    },
    create_payments: {
      executor: 'constant-arrival-rate',
      startTime: WARM_UP,
      rate: Number(__ENV.RATE ?? '50'),
      timeUnit: '1s',
      duration: __ENV.DURATION ?? '5m',
      preAllocatedVUs: 50,
      maxVUs: 400,
    },
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
    // Named per scenario, so the summary reports the measured part on its own.
    'http_req_duration{scenario:create_payments}': ['p(95)<5000'],
    'http_reqs{scenario:create_payments}': ['count>0'],
  },
};

const firstCreates = new Counter('first_creates');
const replays = new Counter('replays');

// Per virtual user: the keys it sent, and the payment each one created.
const sent = [];

export default function () {
  const reuse = sent.length > 0 && Math.random() < 0.1;
  const request = reuse
    ? sent[Math.floor(Math.random() * sent.length)]
    : {
        key: `load-${__VU}-${__ITER}-${Date.now()}`,
        body: JSON.stringify({ amount_minor: 1_000 + (__ITER % 9_000) }),
        paymentId: null,
      };

  const response = http.post(`${BASE_URL}/v1/payments`, request.body, {
    headers: { ...HEADERS, 'Idempotency-Key': request.key },
    tags: { name: reuse ? 'POST /v1/payments (retry)' : 'POST /v1/payments' },
  });
  const paymentId = response.status === 201 ? response.json('id') : null;

  check(response, {
    'answered 201': (r) => r.status === 201,
    'a retry returns the first payment, not a new one': () =>
      !reuse ||
      (response.headers['Idempotent-Replayed'] === 'true' && paymentId === request.paymentId),
  });

  if (reuse) {
    replays.add(1);
  } else if (paymentId !== null) {
    firstCreates.add(1);
    request.paymentId = paymentId;
    sent.push(request);
    if (sent.length > 200) sent.shift();
  }
}
