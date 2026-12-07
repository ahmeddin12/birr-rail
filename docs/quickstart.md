# Quickstart

> **Sandbox only.** Birr Rail never moves real money. Every payment here is a test payment on the Sandbox provider.

In five steps: get an API key, install the SDK, create a payment, send the customer to checkout, and handle the webhook that tells you the outcome. It takes about 15 minutes. You need Node.js 22 or later; running Birr Rail itself needs Node 24, pnpm 11 and Docker.

## 1. Get an API key

If someone runs Birr Rail for you, ask them for an API key (it starts with `brk_test_`) and the API's address, and skip to step 2.

Otherwise, run it yourself:

```sh
git clone https://github.com/ahmeddin12/birr-rail.git
cd birr-rail
pnpm install
pnpm infra:up                            # Postgres and Redis, in Docker
cp apps/api/.env.example apps/api/.env   # then fill in the two required secrets: the file shows how
pnpm build
pnpm --filter @birr-rail/api db:deploy   # create the tables
pnpm merchant:create "My Shop"
```

The last command prints your API key **once**. Copy it. Then start the API and, in a second terminal, the worker that delivers webhooks:

```sh
pnpm dev          # API on http://localhost:3000
pnpm dev:worker   # delivers webhooks; leave it running
```

In the terminal where you will run the examples below:

```sh
export BIRRRAIL_API_URL=http://localhost:3000
export BIRRRAIL_API_KEY=brk_test_...   # the key you copied
```

## 2. Install the SDK

In a new folder:

```sh
npm init -y
npm pkg set type=module
npm install @birr-rail/sdk
```

If npm says the package is not found, it has not been published yet. Build it from the Birr Rail folder with `pnpm --filter @birr-rail/sdk build`, run `pnpm pack` in `packages/sdk`, and `npm install` the `.tgz` file it makes.

## 3. Create a payment

Save this as `create-payment.mjs`:

```js
import { Client } from '@birr-rail/sdk';

const birrRail = new Client({
  apiKey: process.env.BIRRRAIL_API_KEY,
  baseUrl: process.env.BIRRRAIL_API_URL,
});

const payment = await birrRail.payments.create(
  {
    amount_minor: 45_050, // 450.50 birr: amounts are integers in santim
    merchant_reference: 'order-1042',
    return_url: 'http://localhost:4000/thanks',
  },
  { idempotencyKey: 'order-1042' },
);

console.log(payment.id, payment.status);
console.log('Send the customer to', payment.checkout_url);
```

Run it with `node create-payment.mjs`. The payment is `pending`, with a `checkout_url`.

Run it again: you get the same payment back, not a second one, because the Idempotency-Key is the same. That is what makes retrying safe; see [Idempotency](idempotency.md).

## 4. Send the customer to checkout

Open the `checkout_url` in a browser. This is the Sandbox's stand-in for a provider's payment page. Press **Pay**. It confirms the payment and links back to your `return_url`, which nothing serves yet; that is fine.

In a web app, you would redirect instead: `response.redirect(303, payment.checkout_url)`.

Never decide that an order is paid because the customer came back to your `return_url`: anyone can open that address. The webhook in step 5, or `payments.retrieve`, is what tells you.

## 5. Handle the webhook

First, tell Birr Rail where to send webhooks. In the Birr Rail Console, open **Settings**, or call the API:

```sh
curl -X PUT "$BIRRRAIL_API_URL/v1/merchant/webhook-endpoint" \
  -H "Authorization: Bearer $BIRRRAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url":"http://localhost:4000/webhooks"}'
```

The answer holds a `secret`, shown only this once: `export BIRRRAIL_WEBHOOK_SECRET=` it. Birr Rail refuses to send webhooks to your own computer unless the API runs with `BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS=true`, which `apps/api/.env.example` sets for development.

Save this as `webhooks.mjs` and run it with `node webhooks.mjs`:

```js
import { createServer } from 'node:http';
import { Client } from '@birr-rail/sdk';

const birrRail = new Client({
  apiKey: process.env.BIRRRAIL_API_KEY,
  baseUrl: process.env.BIRRRAIL_API_URL,
});
const handled = new Set(); // in a real app: a table with a unique event id

createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const rawBody = Buffer.concat(chunks); // the exact bytes: the signature covers them

  let event;
  try {
    event = birrRail.webhooks.constructEvent(
      rawBody,
      request.headers['birr-rail-signature'],
      process.env.BIRRRAIL_WEBHOOK_SECRET,
    );
  } catch (error) {
    console.error('Refused a delivery:', error.message);
    response.writeHead(400).end();
    return;
  }

  if (!handled.has(event.id)) {
    handled.add(event.id);
    if (event.type.startsWith('payment.')) {
      // Act on the payment as it is now, not on the event's copy, which may be older.
      const payment = await birrRail.payments.retrieve(event.data.object.id);
      console.log(event.type, ': payment', payment.id, 'is', payment.status);
    } else {
      console.log(event.type);
    }
  }
  response.writeHead(200).end();
}).listen(4000, () => console.log('Waiting for webhooks on http://localhost:4000'));
```

Now create a new payment with a new reference and key (change `order-1042` to `order-1043` in both places in `create-payment.mjs`), pay it at its `checkout_url`, and watch `webhooks.mjs` print `payment.succeeded`.

You have taken a payment from start to finish. Next:

- [Webhooks](webhooks.md): retries, duplicates, ordering, and verifying without the SDK.
- [Testing](testing.md): declines, outages, lost and duplicate provider webhooks.
- [Errors](errors.md): what each error code means.
