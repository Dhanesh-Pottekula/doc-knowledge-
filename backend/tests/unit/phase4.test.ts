import { describe, expect, it, vi } from 'vitest';
import { extractBaseStem } from '../../src/domain/filenameUtils.js';
import { OpenAICompatibleLLMClient } from '../../src/gateways/ai/openaiCompatibleLlmClient.js';
import type { ILLMProvider, LLMRequest } from '../../src/gateways/ai/interfaces.js';
import {
  HierarchicalTableChunker,
  type IChunkSafetyScanner,
} from '../../src/gateways/chunker/hierarchicalTableChunker.js';
import type { ParsedDocument } from '../../src/gateways/parsers/parser.interface.js';

const mockSafetyScanner: IChunkSafetyScanner = {
  scanTextForInjection: () => ({ flagged: false, notes: [] }),
  escapeXmlAttr: (s) => s.replace(/"/g, '&quot;'),
  escapeSourceDelimiters: (s) => s,
};

const mockHelperLlm: ILLMProvider = {
  complete: async () => ({
    content: JSON.stringify({
      summary_bullets: ['Bullet 1', 'Bullet 2'],
      topics: ['SLA', 'Pricing'],
    }),
  }),
  stream: async function* () {
    yield { delta: '' };
  },
};

describe('Phase 4: Gateways, Dual Chunker & Groq Client', () => {
  it('(a) splits oversized Markdown tables on row boundaries and repeats headers on every parent', async () => {
    const chunker = new HierarchicalTableChunker(mockHelperLlm);
    const headers = ['Tier', 'Monthly Uptime', 'Q3 Penalty Credit', 'Escalation Window'];
    // Create 120 rows so total tokens exceed 1100
    const rows = Array.from({ length: 120 }, (_, i) => [
      `Tier ${i + 1} Enterprise`,
      '99.95%',
      `${(i % 20) + 5}%`,
      `${(i % 12) + 1} hours`,
    ]);

    const parsedDoc: ParsedDocument = {
      page_count: 3,
      table_count: 1,
      unreadable_pages: [],
      is_fully_scanned: false,
      hidden_text_pages: [],
      blocks: [
        {
          block_type: 'table',
          page_start: 1,
          page_end: 3,
          section_path: 'Section 4 > 4.2 Enterprise SLA Credits',
          char_start: 0,
          char_end: 5000,
          text: 'placeholder',
          table_headers: headers,
          table_rows: rows,
        },
      ],
    };

    const res = await chunker.buildHierarchy(
      { title: 'Acme_MSA.pdf', versionNumber: 1 },
      parsedDoc,
      mockSafetyScanner
    );

    expect(res.parents.length).toBeGreaterThan(1);
    for (const p of res.parents) {
      expect(p.chunk_type).toBe('table');
      expect(p.verbatim_text).toContain('Table: Section 4 > 4.2 Enterprise SLA Credits');
      expect(p.verbatim_text).toContain(
        '| Tier | Monthly Uptime | Q3 Penalty Credit | Escalation Window |'
      );
    }
  });

  it('(b) creates both table_summary and linearized table_rows children per table parent', async () => {
    const summaryLlm: ILLMProvider = {
      complete: async (req: LLMRequest) => {
        if (req.messages[0]?.content.includes('summarize data tables')) {
          return { content: 'This table lists SLA tiers, uptime targets, and credit percentages.' };
        }
        return {
          content: JSON.stringify({
            summary_bullets: ['SLA summary'],
            topics: ['SLA'],
          }),
        };
      },
      stream: async function* () {
        yield { delta: '' };
      },
    };

    const chunker = new HierarchicalTableChunker(summaryLlm);
    const parsedDoc: ParsedDocument = {
      page_count: 1,
      table_count: 1,
      unreadable_pages: [],
      is_fully_scanned: false,
      hidden_text_pages: [],
      blocks: [
        {
          block_type: 'table',
          page_start: 14,
          page_end: 14,
          section_path: 'SLA Schedule',
          char_start: 0,
          char_end: 400,
          text: '',
          table_headers: ['Support Tier', 'Uptime', 'Q3 Credit'],
          table_rows: [
            ['Tier 1', '99.0%', '5%'],
            ['Tier 2', '99.5%', '10%'],
            ['Tier 3', '99.9%', '15%'],
            ['Tier 3 Plus', '99.95%', '20%'],
          ],
        },
      ],
    };

    const res = await chunker.buildHierarchy(
      { title: 'Acme_MSA.pdf', versionNumber: 2 },
      parsedDoc,
      mockSafetyScanner
    );

    expect(res.parents).toHaveLength(1);
    const summaries = res.children.filter((c) => c.child_kind === 'table_summary');
    const rowChildren = res.children.filter((c) => c.child_kind === 'table_rows');

    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.search_text).toContain('[Doc: Acme_MSA.pdf (v2) | Section: SLA Schedule | Page: 14]');
    expect(summaries[0]!.search_text).toContain('SLA tiers');

    expect(rowChildren).toHaveLength(1);
    expect(rowChildren[0]!.search_text).toContain(
      'Support Tier: Tier 2 | Uptime: 99.5% | Q3 Credit: 10%'
    );
  });

  it('(c) normalizes base_stem across Policy_v2.pdf and Policy (1).pdf', () => {
    expect(extractBaseStem('Policy.pdf')).toBe('policy');
    expect(extractBaseStem('Policy_v2.pdf')).toBe('policy');
    expect(extractBaseStem('Policy-v12.pdf')).toBe('policy');
    expect(extractBaseStem('Policy (1).pdf')).toBe('policy');
    expect(extractBaseStem('Acme_MSA_v2.docx')).toBe('acme_msa');
  });

  it('(d) scopes Groq reasoning_effort by model and retries on HTTP 429', async () => {
    const gptOssClient = new OpenAICompatibleLLMClient({
      provider: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk_test',
      model: 'openai/gpt-oss-20b',
      timeoutMs: 5000,
    });
    const qwenClient = new OpenAICompatibleLLMClient({
      provider: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk_test',
      model: 'qwen/qwen3.8-27b',
      timeoutMs: 5000,
    });
    const omniClient = new OpenAICompatibleLLMClient({
      provider: 'openai',
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'omni',
      model: 'openai/gpt-oss-20b',
      timeoutMs: 5000,
    });

    expect(
      gptOssClient.buildRequestBody({ messages: [{ role: 'user', content: 'hi' }] }, false)
        .reasoning_effort
    ).toBe('low');
    expect(
      qwenClient.buildRequestBody({ messages: [{ role: 'user', content: 'hi' }] }, false)
        .reasoning_effort
    ).toBe('none');
    expect(
      omniClient.buildRequestBody({ messages: [{ role: 'user', content: 'hi' }] }, false)
        .reasoning_effort
    ).toBeUndefined();

    // Test 429 retry-after backoff
    let calls = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('rate limited', {
          status: 429,
          headers: { 'retry-after': '0.01' },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Recovered after 429' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    try {
      const res = await gptOssClient.complete({
        messages: [{ role: 'user', content: 'test' }],
      });
      expect(calls).toBe(2);
      expect(res.content).toBe('Recovered after 429');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
