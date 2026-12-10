import { describe, expect, it } from 'vitest';
import { fuseReciprocalRank } from '../../src/services/ragOrchestratorService.js';
import type { HybridCandidate } from '../../src/repositories/chunkRepository.js';

describe('Phase 6: Hybrid RRF Fusion', () => {
  it('fuses dense and sparse hits via RRF (k=60) and prioritizes overlapping hits', () => {
    const dense: HybridCandidate[] = [
      {
        child_id: 'c1',
        parent_chunk_id: 'p1',
        document_id: 'd1',
        version_id: 'v1',
        child_kind: 'prose_window',
        search_text: 'text 1',
        rank: 1,
        score: 0.9,
      },
      {
        child_id: 'c2',
        parent_chunk_id: 'p2',
        document_id: 'd1',
        version_id: 'v1',
        child_kind: 'table_rows',
        search_text: 'text 2',
        rank: 2,
        score: 0.8,
      },
    ];
    const sparse: HybridCandidate[] = [
      {
        child_id: 'c2',
        parent_chunk_id: 'p2',
        document_id: 'd1',
        version_id: 'v1',
        child_kind: 'table_rows',
        search_text: 'text 2',
        rank: 1,
        score: 0.95,
      },
    ];

    const fused = fuseReciprocalRank(dense, sparse, 60, 20);
    expect(fused).toHaveLength(2);
    // c2 appears in both dense (rank 2) and sparse (rank 1), so it wins RRF
    expect(fused[0]!.child_id).toBe('c2');
    expect(fused[0]!.rrf_score).toBeCloseTo(1 / 62 + 1 / 61, 6);
  });
});
