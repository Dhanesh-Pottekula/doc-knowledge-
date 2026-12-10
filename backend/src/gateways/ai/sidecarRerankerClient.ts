import { ExternalServiceError } from '../../domain/errors.js';
import type {
  IRerankerProvider,
  RankedCandidate,
  RerankCandidate,
} from './interfaces.js';

export class SidecarRerankerClient implements IRerankerProvider {
  constructor(
    private readonly sidecarUrl: string,
    public readonly hardFloor: number
  ) {}

  async rerank(
    query: string,
    candidates: RerankCandidate[],
    topK: number,
    signal?: AbortSignal
  ): Promise<RankedCandidate[]> {
    if (candidates.length === 0) return [];

    const capped = candidates.slice(0, 30);
    const res = await fetch(`${this.sidecarUrl}/rerank`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        passages: capped.map((c) => c.text),
        top_k: Math.min(topK, capped.length),
      }),
      signal,
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new ExternalServiceError(
        `Reranker sidecar failed (${res.status}): ${txt}`
      );
    }

    const data = (await res.json()) as {
      results: Array<{ index: number; logit: number; score: number }>;
    };

    const ranked: RankedCandidate[] = [];
    for (const r of data.results) {
      const candidate = capped[r.index];
      if (!candidate) continue;
      ranked.push({
        id: candidate.id,
        index: r.index,
        score: r.score,
        logit: r.logit,
      });
    }
    return ranked;
  }
}
