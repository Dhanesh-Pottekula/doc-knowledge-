'use client';

import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Info,
  Send,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { SafeMarkdown } from '@/lib/safeMarkdown';
import type {
  ChatMessageDTO,
  DocumentWithActiveVersionDTO,
  VerifiedCitationDTO,
} from '@/lib/types';

interface ChatPanelProps {
  documents: DocumentWithActiveVersionDTO[];
  selectedDocIds: string[];
  messages: ChatMessageDTO[];
  streamingContent: string;
  streamStage: 'searching' | 'reranking' | 'generating' | null;
  isStreaming: boolean;
  activeCitation: VerifiedCitationDTO | null;
  onSendMessage: (content: string) => void;
  onStopStreaming: () => void;
  onSelectCitation: (citation: VerifiedCitationDTO) => void;
}

export function ChatPanel({
  documents,
  selectedDocIds,
  messages,
  streamingContent,
  streamStage,
  isStreaming,
  activeCitation,
  onSendMessage,
  onStopStreaming,
  onSelectCitation,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent, streamStage]);

  const readyDocs = documents.filter((d) => d.active_version?.status === 'ready');
  const inFlightV2Docs = documents.filter((d) => {
    const inScope =
      selectedDocIds.length === 0 || selectedDocIds.includes(d.id);
    return (
      inScope &&
      d.active_version &&
      d.indexing_version &&
      ['queued', 'parsing', 'chunking', 'embedding'].includes(
        d.indexing_version.status
      )
    );
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;
    setInput('');
    onSendMessage(trimmed);
  };

  return (
    <section className="flex-1 flex flex-col h-full min-w-0 bg-slate-50">
      {/* In-flight v2 banner */}
      {inFlightV2Docs.length > 0 && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-800 flex items-center gap-2">
          <Info className="h-4 w-4 shrink-0 text-amber-600" />
          <span>
            {inFlightV2Docs
              .map(
                (d) =>
                  `${d.title} v${d.indexing_version!.version_number} is indexing — answers right now use v${d.active_version!.version_number}`
              )
              .join(' · ')}
          </span>
        </div>
      )}

      {/* Messages Area */}
      <div className="flex-1 overflow-y-auto px-4 md:px-8 py-6 space-y-6">
        {readyDocs.length === 0 && messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto">
            <div className="h-12 w-12 rounded-2xl bg-indigo-100 text-indigo-600 flex items-center justify-center mb-4">
              <BookOpen className="h-6 w-6" />
            </div>
            <h2 className="text-lg font-semibold text-slate-900">
              Upload a PDF on the left to start asking questions
            </h2>
            <p className="text-sm text-slate-500 mt-1.5">
              Every answer is grounded in your uploaded documents, with verified
              inline citations and page-level PDF deep links.
            </p>
          </div>
        ) : messages.length === 0 && !isStreaming ? (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto">
            <div className="h-12 w-12 rounded-2xl bg-indigo-100 text-indigo-600 flex items-center justify-center mb-4">
              <Sparkles className="h-6 w-6" />
            </div>
            <h2 className="text-lg font-semibold text-slate-900">
              Ready to search {readyDocs.length} document
              {readyDocs.length === 1 ? '' : 's'}
            </h2>
            <p className="text-sm text-slate-500 mt-1.5">
              Ask about tables, clauses, metrics, or request a summary.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-2xl rounded-2xl bg-indigo-600 px-4 py-2.5 text-sm text-white shadow-sm">
                    {msg.content}
                  </div>
                </div>
              );
            }

            return (
              <div key={msg.id} className="flex justify-start">
                <div
                  className={`max-w-3xl w-full rounded-2xl border p-4 shadow-sm ${
                    msg.is_abstention
                      ? 'border-amber-200 bg-amber-50/70'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  {msg.is_abstention && (
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800 mb-2">
                      <AlertCircle className="h-4 w-4 text-amber-600" />
                      Abstention — Insufficient Evidence
                    </div>
                  )}

                  <SafeMarkdown content={msg.content} />

                  {msg.citations.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap gap-1.5">
                      {msg.citations.map((cit) => {
                        const isSelected =
                          activeCitation?.id !== undefined &&
                          cit.id !== undefined &&
                          activeCitation.id === cit.id;

                        return cit.is_source_deleted ? (
                          <button
                            key={cit.citation_index}
                            onClick={() => onSelectCitation(cit)}
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition ${
                              isSelected
                                ? 'border-slate-500 bg-slate-200 text-slate-800 ring-2 ring-slate-300'
                                : 'border-slate-200 bg-slate-100 text-slate-500 hover:bg-slate-200'
                            }`}
                          >
                            <Trash2 className="h-3 w-3" />
                            [{cit.citation_index}] [Source permanently deleted]
                          </button>
                        ) : (
                          <button
                            key={cit.citation_index}
                            onClick={() => onSelectCitation(cit)}
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                              isSelected
                                ? 'border-indigo-500 bg-indigo-100 text-indigo-900 ring-2 ring-indigo-300'
                                : 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                            }`}
                          >
                            [{cit.citation_index}] {cit.document_title} · v
                            {cit.version_number} · p. {cit.page_start}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {/* Active Streaming Bubble */}
        {isStreaming && (
          <div className="flex justify-start">
            <div className="max-w-3xl w-full rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              {streamStage && (
                <div className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-indigo-600 animate-pulse" />
                  {streamStage === 'searching' && 'Searching...'}
                  {streamStage === 'reranking' && 'Reranking...'}
                  {streamStage === 'generating' && 'Answering...'}
                </div>
              )}
              {streamingContent ? (
                <SafeMarkdown content={streamingContent} />
              ) : (
                <div className="text-sm text-slate-400">Thinking...</div>
              )}
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div className="border-t border-slate-200 bg-white p-4">
        <form
          onSubmit={handleSubmit}
          className="max-w-3xl mx-auto flex items-center gap-2"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              selectedDocIds.length > 0
                ? `Ask a question across ${selectedDocIds.length} selected document(s)...`
                : 'Ask a question about your documents...'
            }
            disabled={isStreaming}
            className="flex-1 rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100"
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={onStopStreaming}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-900 transition"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50 transition"
            >
              <Send className="h-4 w-4" />
              Send
            </button>
          )}
        </form>
      </div>
    </section>
  );
}
