import type { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PollingLoop } from './polling-loop.js';

const logError = vi.fn();
const logger = { error: logError } as unknown as Logger;

describe('PollingLoop', () => {
  it('reports a failed run and keeps going', async () => {
    const failure = new Error('database went away');
    let runs = 0;
    const reported: unknown[] = [];
    const loop = new PollingLoop(
      () => {
        runs += 1;
        return runs === 1 ? Promise.reject(failure) : Promise.resolve(0);
      },
      1,
      logger,
      (error) => reported.push(error),
    );

    loop.start();
    await vi.waitFor(() => {
      expect(runs).toBeGreaterThanOrEqual(3);
    });
    await loop.stop();

    expect(reported).toEqual([failure]);
    expect(logError).toHaveBeenCalledWith({ error: 'database went away' }, 'Polling run failed');
  });
});
