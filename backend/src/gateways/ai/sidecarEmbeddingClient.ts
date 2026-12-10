import { ExternalServiceError } from '../../domain/errors.js';
import type { IEmbeddingProvider } from './interfaces.js';

export class SidecarEmbeddingClient implements IEmbeddingProvider {
  constructor(
    private readonly sidecarUrl: string,
    private readonly batchSize = 64
  ) {}

  async embedBatch(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];
    const results: number[][] = [];

    for (let i = 0; i < texts.length; i += this.batchSize) {
      const slice = texts.slice(i, i + this.batchSize);
      const vectors = await this.callEmbed(slice, false, signal);
      results.push(...vectors);
    }

    return results;
  }

  async embedQuery(text: string, signal?: AbortSignal): Promise<number[]> {
    const vectors = await this.callEmbed([text], true, signal);
    const vec = vectors[0];
    if (!vec) {
      throw new ExternalServiceError(
        'Embedding sidecar returned empty vector for query'
      );
    }
    return vec;
  }

  private async callEmbed(
    texts: string[],
    isQuery: boolean,
    signal?: AbortSignal
  ): Promise<number[][]> {
    const res = await fetch(`${this.sidecarUrl}/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts, is_query: isQuery }),
      signal,
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new ExternalServiceError(
        `Embedding sidecar failed (${res.status}): ${txt}`
      );
    }

    const data = (await res.json()) as { vectors: number[][]; dim: number };
    return data.vectors;
  }
}
