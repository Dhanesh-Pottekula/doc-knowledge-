'use client';

import { ExternalLink, FileText, Trash2, X } from 'lucide-react';
import { SafeMarkdown } from '@/lib/safeMarkdown';
import type { VerifiedCitationDTO } from '@/lib/types';

interface EvidenceDrawerProps {
  citation: VerifiedCitationDTO | null;
  onClose: () => void;
}

function HighlightedExcerpt({
  text,
  start,
  end,
  chunkType,
}: {
  text: string;
  start: number | null;
  end: number | null;
  chunkType: 'text' | 'table';
}) {
  if (chunkType === 'table') {
    // Render crisp GFM table + show quoted span callout if available
    return (
      <div className="space-y-3">
        <SafeMarkdown content={text} />
      </div>
    );
  }

  if (
    start === null ||
    end === null ||
    start < 0 ||
    end > text.length ||
    start >= end
  ) {
    return (
      <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">
        {text}
      </div>
    );
  }

  const before = text.slice(0, start);
  const match = text.slice(start, end);
  const after = text.slice(end);

  return (
    <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">
      {before}
      <mark className="rounded bg-amber-200/80 px-0.5 text-slate-900 font-medium">
        {match}
      </mark>
      {after}
    </div>
  );
}

export function EvidenceDrawer({ citation, onClose }: EvidenceDrawerProps) {
  if (!citation) return null;

  return (
    <aside className="w-full md:w-[420px] shrink-0 border-l border-slate-200 bg-white flex flex-col h-full">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="h-4 w-4 text-indigo-600 shrink-0" />
          <span className="text-sm font-semibold text-slate-900 truncate">
            Source Evidence [{citation.citation_index}]
          </span>
        </div>
        <button
          onClick={onClose}
          className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs space-y-1">
          <div className="font-semibold text-slate-900 flex items-center gap-1.5 flex-wrap">
            <span>{citation.document_title}</span>
            <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700">
              v{citation.version_number}{' '}
              {citation.is_version_superseded ? '(Superseded)' : '(Active)'}
            </span>
          </div>
          <div className="text-slate-600">
            {citation.section_path ? `${citation.section_path} · ` : ''}Page{' '}
            {citation.page_start}
          </div>
        </div>

        {citation.is_source_deleted ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600 flex items-start gap-2.5">
            <Trash2 className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-medium text-slate-800">
                Source permanently deleted
              </div>
              <p className="text-xs text-slate-500 mt-1">
                This document was hard-deleted by the owner. All excerpts and
                file contents have been purged.
              </p>
            </div>
          </div>
        ) : (
          <>
            {citation.quoted_span && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-800 mb-1">
                  Matched Quote
                </div>
                <div className="text-xs text-slate-800 font-mono break-words bg-amber-100/70 rounded px-2 py-1">
                  {citation.quoted_span}
                </div>
              </div>
            )}

            {citation.excerpt_snapshot && (
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  Full Section Excerpt
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <HighlightedExcerpt
                    text={citation.excerpt_snapshot}
                    start={citation.highlight_start}
                    end={citation.highlight_end}
                    chunkType={citation.chunk_type}
                  />
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {!citation.is_source_deleted && citation.pdf_deep_link && (
        <div className="border-t border-slate-200 p-4 bg-slate-50">
          <a
            href={citation.pdf_deep_link}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 transition"
          >
            <ExternalLink className="h-4 w-4" />
            Jump to Page {citation.page_start} in PDF
          </a>
        </div>
      )}
    </aside>
  );
}
