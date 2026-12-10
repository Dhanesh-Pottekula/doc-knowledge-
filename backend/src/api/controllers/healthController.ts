import type { Request, Response } from 'express';
import type { TenantTransactionManager } from '../../db/tenantTx.js';

export class HealthController {
  constructor(
    private readonly txManager: TenantTransactionManager,
    private readonly mlSidecarUrl: string
  ) {}

  check = async (_req: Request, res: Response): Promise<void> => {
    let dbOk = false;
    let sidecarOk = false;

    try {
      await this.txManager.verifyRuntimeSecurity();
      dbOk = true;
    } catch {
      dbOk = false;
    }

    try {
      const r = await fetch(`${this.mlSidecarUrl}/health`, {
        signal: AbortSignal.timeout(3000),
      });
      sidecarOk = r.ok;
    } catch {
      sidecarOk = false;
    }

    const healthy = dbOk && sidecarOk;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      postgres_rls_pgvector: dbOk,
      ml_sidecar: sidecarOk,
    });
  };
}
