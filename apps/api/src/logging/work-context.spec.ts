import { Writable } from 'node:stream';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { buildPinoHttpOptions } from './logger.options.js';
import {
  logContextFields,
  runWithWorkContext,
  setWorkPayment,
  workContext,
} from './work-context.js';

describe('the work context', () => {
  it('adds nothing outside any work', () => {
    expect(workContext()).toBeUndefined();
    expect(logContextFields()).toEqual({});
  });

  it('is seen by everything the work starts, including after awaits', async () => {
    await runWithWorkContext({ requestId: 'req_1' }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(logContextFields()).toEqual({ request_id: 'req_1' });
    });
  });

  it('keeps concurrent pieces of work apart', async () => {
    const seen = await Promise.all(
      ['req_a', 'req_b'].map((requestId, index) =>
        runWithWorkContext({ requestId }, async () => {
          setWorkPayment(`pay_${String(index)}`);
          await new Promise((resolve) => setTimeout(resolve, 5 - index));
          return logContextFields();
        }),
      ),
    );
    expect(seen).toEqual([
      { request_id: 'req_a', payment_id: 'pay_0' },
      { request_id: 'req_b', payment_id: 'pay_1' },
    ]);
  });

  it('does not let a payment named inside one piece of work reach the next', () => {
    runWithWorkContext({ requestId: 'req_1' }, () => {
      setWorkPayment('pay_1');
    });
    runWithWorkContext({ requestId: 'req_2' }, () => {
      expect(logContextFields()).toEqual({ request_id: 'req_2' });
    });
  });

  it('puts the ids on every log line the API and worker write', () => {
    const lines: Record<string, unknown>[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
        done();
      },
    });
    const { mixin } = buildPinoHttpOptions({ BIRRRAIL_LOG_LEVEL: 'info' });
    const logger = pino({ mixin }, sink);

    runWithWorkContext({ requestId: 'req_1', paymentId: 'pay_1' }, () => {
      logger.info('inside');
    });
    logger.info('outside');

    expect(lines[0]).toMatchObject({ request_id: 'req_1', payment_id: 'pay_1', msg: 'inside' });
    expect(lines[1]).not.toHaveProperty('request_id');
  });
});
