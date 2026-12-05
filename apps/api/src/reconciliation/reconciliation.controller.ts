import { Controller, Get, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentMerchant } from '../auth/authenticated-request.js';
import { ApiError } from '../errors/api-error.js';
import type { ReconciliationItem, ReconciliationRun } from '../generated/prisma/client.js';
import {
  type Page,
  type PageQuery,
  afterCursor,
  decodeCursor,
  pageQuerySchema,
  toPage,
} from '../pagination/cursor.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ValidQuery } from '../validation/valid-params.js';

export interface ReconciliationRunResponse {
  id: string;
  object: 'reconciliation_run';
  provider: string;
  status: ReconciliationRun['status'];
  window_start: string;
  window_end: string;
  started_at: string;
  finished_at: string | null;
  /** This merchant's items only. */
  auto_fixed: number;
  flagged: number;
}

export interface ReconciliationItemResponse {
  id: string;
  object: 'reconciliation_item';
  run_id: string;
  payment_id: string | null;
  kind: string;
  resolution: ReconciliationItem['resolution'];
  local_status: string | null;
  provider_status: string | null;
  local_amount_minor: number | null;
  created_at: string;
}

const runIdSchema = z.uuid();

/**
 * Runs cover all merchants, but each merchant sees only its own items and counts. Transactions
 * only the provider knows belong to no merchant and are not shown here.
 */
@ApiTags('Reconciliation')
@Controller('v1/reconciliation/runs')
export class ReconciliationController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async listRuns(
    @CurrentMerchant() merchantId: string,
    @ValidQuery(pageQuerySchema) query: PageQuery,
  ): Promise<Page<ReconciliationRunResponse>> {
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const runs = await this.prisma.reconciliationRun.findMany({
      where: afterCursor(cursor, 'startedAt'),
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const counts = await this.prisma.reconciliationItem.groupBy({
      by: ['runId', 'resolution'],
      where: { merchantId, runId: { in: runs.map((run) => run.id) } },
      _count: true,
    });
    const countOf = (runId: string, resolution: string) =>
      counts.find((group) => group.runId === runId && group.resolution === resolution)?._count ?? 0;

    return toPage(
      runs,
      query.limit,
      (run) => ({ at: run.startedAt, id: run.id }),
      (run) => ({
        id: run.id,
        object: 'reconciliation_run',
        provider: run.provider,
        status: run.status,
        window_start: run.windowStart.toISOString(),
        window_end: run.windowEnd.toISOString(),
        started_at: run.startedAt.toISOString(),
        finished_at: run.finishedAt?.toISOString() ?? null,
        auto_fixed: countOf(run.id, 'auto_fixed'),
        flagged: countOf(run.id, 'flagged'),
      }),
    );
  }

  @Get(':id/items')
  async listItems(
    @CurrentMerchant() merchantId: string,
    @Param('id') runId: string,
    @ValidQuery(pageQuerySchema) query: PageQuery,
  ): Promise<Page<ReconciliationItemResponse>> {
    const exists =
      runIdSchema.safeParse(runId).success &&
      (await this.prisma.reconciliationRun.count({ where: { id: runId } })) === 1;
    if (!exists) {
      throw new ApiError(404, 'not_found_error', 'reconciliation_run_not_found', 'No such run.');
    }
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const items = await this.prisma.reconciliationItem.findMany({
      where: { runId, merchantId, ...afterCursor(cursor, 'createdAt') },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });

    return toPage(
      items,
      query.limit,
      (item) => ({ at: item.createdAt, id: item.id }),
      (item) => ({
        id: item.id,
        object: 'reconciliation_item',
        run_id: item.runId,
        payment_id: item.paymentId,
        kind: item.kind,
        resolution: item.resolution,
        local_status: item.localStatus,
        provider_status: item.providerStatus,
        local_amount_minor: item.localAmountMinor === null ? null : Number(item.localAmountMinor),
        created_at: item.createdAt.toISOString(),
      }),
    );
  }
}
