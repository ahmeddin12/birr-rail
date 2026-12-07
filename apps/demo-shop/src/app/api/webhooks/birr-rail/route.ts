import { birrRail, orderStore, webhookSecret } from '@/lib/server';
import { receiveWebhook } from '@/lib/webhook';

/** Where Birr Rail delivers this shop's events. */
export async function POST(request: Request): Promise<Response> {
  // The exact bytes received: the signature covers them, so nothing may parse them first.
  const rawBody = new Uint8Array(await request.arrayBuffer());
  const client = birrRail();
  const result = await receiveWebhook(rawBody, request.headers.get('birr-rail-signature'), {
    verify: (body, signature) => client.webhooks.constructEvent(body, signature, webhookSecret()),
    retrievePayment: (id) => client.payments.retrieve(id),
    store: await orderStore(),
  });
  return new Response(null, { status: result.status });
}
