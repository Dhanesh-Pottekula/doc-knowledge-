import type { ParentChunkWithMeta } from '../repositories/chunkRepository.js';
import type { CitationInsertInput } from '../repositories/chatRepository.js';
import type { PromptSafetyService } from './promptSafetyService.js';

export interface VerifiedAnswer {
  finalContent: string;
  citations: CitationInsertInput[];
  isSelfAbstention: boolean;
}

interface RawCitationEntry {
  handle: string;
  quote: string;
}

export interface SpanMatch {
  start: number;
  end: number;
  matchedText: string;
}

const ABSTENTION_PHRASES = [
  'could not find reliable evidence',
  'cannot find reliable evidence',
  'not mentioned in the provided',
  'not present in the provided',
  'no information in the provided',
  'unable to answer based on the provided',
  'not covered in your uploaded documents',
];

function isSelfAbstentionText(prose: string): boolean {
  const lower = prose.toLowerCase();
  return ABSTENTION_PHRASES.some((p) => lower.includes(p));
}

function normalizeWithIndexMap(text: string): {
  norm: string;
  origIndices: number[];
} {
  let norm = '';
  const origIndices: number[] = [];
  let inWhitespace = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      if (!inWhitespace && norm.length > 0) {
        norm += ' ';
        origIndices.push(i);
        inWhitespace = true;
      }
    } else {
      norm += ch.toLowerCase();
      origIndices.push(i);
      inWhitespace = false;
    }
  }
  return { norm: norm.trimEnd(), origIndices };
}

export class CitationVerifierService {
  constructor(private readonly safetyService: PromptSafetyService) {}

  resolveSpanOffsets(quote: string, verbatim: string): SpanMatch | null {
    const trimmedQuote = quote.trim();
    if (!trimmedQuote || !verbatim) return null;

    // Tier 1: Exact substring match
    const exactIdx = verbatim.indexOf(trimmedQuote);
    if (exactIdx !== -1) {
      return {
        start: exactIdx,
        end: exactIdx + trimmedQuote.length,
        matchedText: verbatim.slice(exactIdx, exactIdx + trimmedQuote.length),
      };
    }

    // Tier 2: Case & whitespace-normalized match
    const { norm: normVer, origIndices } = normalizeWithIndexMap(verbatim);
    const normQuote = trimmedQuote.replace(/\s+/g, ' ').toLowerCase();
    if (normQuote.length >= 4) {
      const normIdx = normVer.indexOf(normQuote);
      if (normIdx !== -1) {
        const start = origIndices[normIdx] ?? 0;
        const endOrigIdx = origIndices[normIdx + normQuote.length - 1] ?? start;
        const end = Math.min(verbatim.length, endOrigIdx + 1);
        return {
          start,
          end,
          matchedText: verbatim.slice(start, end),
        };
      }
    }

    // Tier 3: Bounded sliding-window token overlap (>= 0.75)
    const quoteTokens = normQuote
      .split(/[^a-z0-9.%]+/)
      .filter((t) => t.length > 0);
    if (quoteTokens.length < 2) return null;

    const quoteSet = new Set(quoteTokens);
    const lines = verbatim.split('\n');
    let bestScore = 0;
    let bestSpan: SpanMatch | null = null;
    let cursor = 0;

    for (const line of lines) {
      const lineLen = line.length;
      if (line.trim().length > 0) {
        const lineTokens = line
          .toLowerCase()
          .split(/[^a-z0-9.%]+/)
          .filter((t) => t.length > 0);
        if (lineTokens.length > 0) {
          let overlap = 0;
          for (const qt of quoteSet) {
            if (lineTokens.includes(qt)) overlap += 1;
          }
          const score = overlap / quoteSet.size;
          if (score >= 0.75 && score > bestScore) {
            bestScore = score;
            bestSpan = {
              start: cursor,
              end: cursor + lineLen,
              matchedText: line,
            };
          }
        }
      }
      cursor += lineLen + 1;
    }

    return bestSpan;
  }

  extractAndVerify(
    rawAnswer: string,
    handleMap: Map<string, ParentChunkWithMeta>
  ): VerifiedAnswer {
    // 1. Split visible prose from <citations_json>...</citations_json>
    const tagMatch = /<citations_json>\s*([\s\S]*?)\s*<\/citations_json>/i.exec(
      rawAnswer
    );
    let prose = tagMatch
      ? rawAnswer.slice(0, tagMatch.index).trim()
      : rawAnswer.replace(/<citations_json>[\s\S]*$/i, '').trim();

    prose = this.safetyService.stripEgressVectors(prose);

    // 2. Parse raw citation JSON (stripping optional markdown fences, with regex fallback)
    const rawEntries: RawCitationEntry[] = [];
    if (tagMatch && tagMatch[1]) {
      try {
        const cleanedJson = tagMatch[1]
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const parsed = JSON.parse(cleanedJson) as unknown;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (
              typeof item === 'object' &&
              item !== null &&
              typeof (item as Record<string, unknown>).handle === 'string'
            ) {
              const obj = item as Record<string, unknown>;
              rawEntries.push({
                handle: (obj.handle as string).trim(),
                quote: typeof obj.quote === 'string' ? obj.quote : '',
              });
            }
          }
        }
      } catch {
        // Fallback below
      }
    }

    // Fallback: extract [S1], [Source 1], or [1] handles from prose if JSON missing/malformed
    if (rawEntries.length === 0) {
      const seen = new Set<string>();
      for (const m of prose.matchAll(/\[(?:S|Source\s*)?(\d+)\]/gi)) {
        const h = `S${m[1]!}`;
        if (!seen.has(h) && handleMap.has(h)) {
          seen.add(h);
          rawEntries.push({ handle: h, quote: '' });
        }
      }
    }

    // 3. Validate handles against handleMap and resolve span offsets (best-effort)
    const validMap = new Map<string, { index: number; entry: CitationInsertInput }>();
    let nextIndex = 1;

    for (const raw of rawEntries) {
      const normalizedHandle = raw.handle.replace(/^Source\s*/i, 'S').replace(/^(\d+)$/, 'S$1');
      const parent = handleMap.get(normalizedHandle);
      if (!parent) continue;
      if (validMap.has(normalizedHandle)) continue;

      const span = raw.quote
        ? this.resolveSpanOffsets(
            raw.quote.replace(/\|/g, ' '),
            parent.verbatim_text
          ) ?? this.resolveSpanOffsets(raw.quote, parent.verbatim_text)
        : null;

      const citationIndex = nextIndex++;
      validMap.set(normalizedHandle, {
        index: citationIndex,
        entry: {
          citation_index: citationIndex,
          handle: normalizedHandle,
          document_id: parent.document_id,
          version_id: parent.version_id,
          parent_chunk_id: parent.id,
          document_title: parent.document_title,
          version_number: parent.version_number,
          page_start: parent.page_start,
          section_path: parent.section_path,
          chunk_type: parent.chunk_type,
          quoted_span: span ? span.matchedText : raw.quote || parent.verbatim_text.slice(0, 140),
          highlight_start: span ? span.start : null,
          highlight_end: span ? span.end : null,
          excerpt_snapshot: parent.verbatim_text,
        },
      });
    }

    // 4. Remap [Sn] / [Source n] in prose to [1], [2], ... and strip unverified [S99] handles
    const finalContent = prose
      .replace(/\[(?:S|Source\s*)(\d+)\]/gi, (_full, num: string) => {
        const mapped = validMap.get(`S${num}`);
        return mapped ? `[${mapped.index}]` : '';
      })
      .replace(/\s{2,}/g, ' ')
      .trim();

    const citations = Array.from(validMap.values())
      .sort((a, b) => a.index - b.index)
      .map((v) => v.entry);

    const isSelfAbstention = isSelfAbstentionText(finalContent);

    return {
      finalContent,
      citations,
      isSelfAbstention,
    };
  }
}
