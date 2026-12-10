'use client';

import { useRef, useState } from 'react';
import {
  AlertTriangle,
  FileText,
  Info,
  LogOut,
  MessageSquare,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AuthUserDTO,
  ConversationDTO,
  DocumentWithActiveVersionDTO,
  VersionStatus,
} from '@/lib/types';

interface DocumentSidebarProps {
  user: AuthUserDTO;
  documents: DocumentWithActiveVersionDTO[];
  selectedDocIds: string[];
  onToggleDocScope: (docId: string) => void;
  onClearDocScope: () => void;
  onUploadFile: (file: File, targetDocId?: string) => void;
  onOpenOverview: (doc: DocumentWithActiveVersionDTO) => void;
  onRequestDeleteDoc: (doc: DocumentWithActiveVersionDTO) => void;
  conversations: ConversationDTO[];
  activeConvId: string | null;
  onSelectConversation: (convId: string) => void;
  onNewConversation: () => void;
  onDeleteConversation: (convId: string) => void;
  onLogout: () => void;
  uploading: boolean;
}

const STAGE_LABEL: Record<VersionStatus, string> = {
  queued: 'Queued',
  parsing: 'Parsing',
  chunking: 'Chunking',
  embedding: 'Embedding',
  ready: 'Ready',
  superseded: 'Superseded',
  failed: 'Failed',
};

export function DocumentSidebar({
  user,
  documents,
  selectedDocIds,
  onToggleDocScope,
  onClearDocScope,
  onUploadFile,
  onOpenOverview,
  onRequestDeleteDoc,
  conversations,
  activeConvId,
  onSelectConversation,
  onNewConversation,
  onDeleteConversation,
  onLogout,
  uploading,
}: DocumentSidebarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const versionInputRef = useRef<HTMLInputElement | null>(null);
  const [versionTargetDocId, setVersionTargetDocId] = useState<string | null>(
    null
  );
  const [dragging, setDragging] = useState(false);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUploadFile(file);
  };

  return (
    <aside className="w-80 shrink-0 border-r border-slate-200 bg-white flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-md bg-indigo-600 text-white flex items-center justify-center">
            <FileText className="h-4 w-4" />
          </div>
          <span className="font-semibold text-sm text-slate-900">
            ViralLens DocChat
          </span>
        </div>
        <button
          onClick={onLogout}
          title="Sign out"
          className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>

      {/* Upload Dropzone */}
      <div className="p-3 border-b border-slate-200">
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx,.md,.txt"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadFile(f);
            e.target.value = '';
          }}
        />
        <input
          ref={versionInputRef}
          type="file"
          accept=".pdf,.docx,.md,.txt"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f && versionTargetDocId) {
              onUploadFile(f, versionTargetDocId);
            }
            setVersionTargetDocId(null);
            e.target.value = '';
          }}
        />

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`cursor-pointer rounded-xl border-2 border-dashed p-3.5 text-center transition ${
            dragging
              ? 'border-indigo-500 bg-indigo-50'
              : 'border-slate-300 hover:border-indigo-400 hover:bg-slate-50'
          }`}
        >
          <Upload className="h-5 w-5 mx-auto text-indigo-600 mb-1" />
          <div className="text-xs font-medium text-slate-800">
            {uploading ? 'Uploading...' : 'Drop PDF, DOCX, MD, or TXT'}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Click to browse (max 25 MB)
          </div>
        </div>
      </div>

      {/* Documents List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        <div>
          <div className="flex items-center justify-between px-1 mb-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Documents ({documents.length})
            </span>
            {selectedDocIds.length > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-indigo-600 font-medium">
                  {selectedDocIds.length} scoped
                </span>
                <button
                  onClick={onClearDocScope}
                  className="text-[10px] text-slate-400 hover:text-slate-700 underline"
                >
                  Clear
                </button>
              </div>
            )}
          </div>

          {documents.length === 0 ? (
            <p className="px-2 py-3 text-xs text-slate-400">
              No documents uploaded yet.
            </p>
          ) : (
            <div className="space-y-1.5">
              {documents.map((doc) => {
                const active = doc.active_version;
                const indexing = doc.indexing_version;
                const displayVer = indexing ?? active;
                const isProcessing =
                  indexing !== null &&
                  ['queued', 'parsing', 'chunking', 'embedding'].includes(
                    indexing.status
                  );
                const isFailed = displayVer?.status === 'failed';
                const checked = selectedDocIds.includes(doc.id);

                return (
                  <div
                    key={doc.id}
                    className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 hover:bg-slate-50 transition"
                  >
                    <div className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!active}
                        onChange={() => onToggleDocScope(doc.id)}
                        title="Scope chat to this document"
                        className="mt-1 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium text-slate-900 truncate">
                            {doc.title}
                          </span>
                          {active && (
                            <span className="shrink-0 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                              v{active.version_number}
                            </span>
                          )}
                        </div>

                        <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                          {isProcessing && indexing && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                              <RefreshCw className="h-2.5 w-2.5 animate-spin" />
                              v{indexing.version_number}{' '}
                              {STAGE_LABEL[indexing.status]}
                            </span>
                          )}
                          {!isProcessing && active && (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-800">
                              Ready · {active.page_count}p
                            </span>
                          )}
                          {isFailed && displayVer && (
                            <span
                              title={displayVer.error_message ?? 'Failed'}
                              className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-medium text-red-700"
                            >
                              Failed
                            </span>
                          )}
                          {active && active.unreadable_pages.length > 0 && (
                            <span
                              title={`Pages ${active.unreadable_pages.join(', ')} appear scanned`}
                              className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
                            >
                              <AlertTriangle className="h-2.5 w-2.5" />
                              OCR
                            </span>
                          )}
                        </div>

                        {isFailed && displayVer?.error_message && (
                          <p className="mt-1 text-[11px] text-red-600 line-clamp-2">
                            {displayVer.error_message}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="mt-2 flex items-center justify-end gap-1 border-t border-slate-200/70 pt-1.5">
                      <button
                        onClick={() => onOpenOverview(doc)}
                        title="What's Inside"
                        className="rounded p-1 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
                      >
                        <Info className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => {
                          setVersionTargetDocId(doc.id);
                          versionInputRef.current?.click();
                        }}
                        title="Upload New Version"
                        className="rounded p-1 text-slate-500 hover:bg-slate-200/70 hover:text-indigo-700"
                      >
                        <Upload className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => onRequestDeleteDoc(doc)}
                        title="Hard Delete"
                        className="rounded p-1 text-slate-500 hover:bg-red-100 hover:text-red-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Chats List */}
        <div>
          <div className="flex items-center justify-between px-1 mb-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Chats
            </span>
            <button
              onClick={onNewConversation}
              className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100"
            >
              <Plus className="h-3 w-3" />
              New Chat
            </button>
          </div>

          <div className="space-y-1">
            {conversations.map((c) => {
              const isActive = c.id === activeConvId;
              return (
                <div
                  key={c.id}
                  className={`group flex items-center justify-between rounded-lg px-2.5 py-2 text-xs cursor-pointer transition ${
                    isActive
                      ? 'bg-indigo-50 text-indigo-900 font-medium'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                  onClick={() => onSelectConversation(c.id)}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-70" />
                    <span className="truncate">{c.title}</span>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteConversation(c.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 rounded p-0.5 text-slate-400 hover:text-red-600"
                    title="Delete chat"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Footer User */}
      <div className="border-t border-slate-200 px-4 py-2.5 text-xs text-slate-500 truncate">
        Signed in as <span className="font-medium text-slate-800">{user.email}</span>
      </div>
    </aside>
  );
}
