'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiClientError, streamChatMessage } from '@/lib/api';
import type {
  AuthUserDTO,
  ChatMessageDTO,
  ConversationDTO,
  DocumentWithActiveVersionDTO,
  VerifiedCitationDTO,
} from '@/lib/types';
import { DocumentSidebar } from '@/components/DocumentSidebar';
import { ChatPanel } from '@/components/ChatPanel';
import { EvidenceDrawer } from '@/components/EvidenceDrawer';
import { VersionConflictModal } from '@/components/VersionConflictModal';
import { DocumentOverviewModal } from '@/components/DocumentOverviewModal';
import { DeleteConfirmModal } from '@/components/DeleteConfirmModal';

interface PendingConflict {
  file: File;
  existingTitle: string;
  currentActiveVersion: number;
}

export default function WorkspacePage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUserDTO | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);

  const [documents, setDocuments] = useState<DocumentWithActiveVersionDTO[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [conversations, setConversations] = useState<ConversationDTO[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageDTO[]>([]);

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamStage, setStreamStage] = useState<
    'searching' | 'reranking' | 'generating' | null
  >(null);

  const [activeCitation, setActiveCitation] =
    useState<VerifiedCitationDTO | null>(null);
  const [overviewDoc, setOverviewDoc] =
    useState<DocumentWithActiveVersionDTO | null>(null);
  const [deleteTargetDoc, setDeleteTargetDoc] =
    useState<DocumentWithActiveVersionDTO | null>(null);
  const [deletingDoc, setDeletingDoc] = useState(false);
  const [pendingConflict, setPendingConflict] =
    useState<PendingConflict | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const refreshDocuments = useCallback(async () => {
    const res = await api.listDocuments();
    setDocuments(res.documents);
  }, []);

  const refreshConversations = useCallback(async () => {
    const res = await api.listConversations();
    setConversations(res.conversations);
    return res.conversations;
  }, []);

  const loadMessages = useCallback(async (convId: string) => {
    const res = await api.getMessages(convId);
    setMessages(res.messages);
  }, []);

  // Boot check
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const meRes = await api.me();
        if (!active) return;
        setUser(meRes.user);
        await refreshDocuments();
        const convs = await refreshConversations();
        if (convs.length > 0 && convs[0]) {
          setActiveConvId(convs[0].id);
          await loadMessages(convs[0].id);
        }
      } catch {
        if (active) router.push('/login');
      } finally {
        if (active) setLoadingAuth(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [router, refreshDocuments, refreshConversations, loadMessages]);

  // Smart polling: ONLY poll every 1.5s while any document has an active indexing version
  useEffect(() => {
    const hasProcessing = documents.some(
      (d) =>
        d.indexing_version !== null &&
        ['queued', 'parsing', 'chunking', 'embedding'].includes(
          d.indexing_version.status
        )
    );
    if (!hasProcessing) return;

    const id = setInterval(() => {
      void refreshDocuments();
    }, 1500);
    return () => clearInterval(id);
  }, [documents, refreshDocuments]);

  const handleUploadFile = async (
    file: File,
    targetDocumentId?: string,
    conflictMode?: 'new_version' | 'separate_document'
  ) => {
    setBannerError(null);
    setUploading(true);
    try {
      await api.uploadDocument(file, {
        target_document_id: targetDocumentId,
        conflict_mode: conflictMode,
      });
      await refreshDocuments();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'VERSION_CONFLICT') {
        setPendingConflict({
          file,
          existingTitle: String(err.details?.existing_title ?? file.name),
          currentActiveVersion: Number(
            err.details?.current_active_version ?? 1
          ),
        });
      } else if (err instanceof ApiClientError) {
        setBannerError(err.message);
      } else {
        setBannerError('Upload failed');
      }
    } finally {
      setUploading(false);
    }
  };

  const handleSelectConversation = async (convId: string) => {
    setActiveConvId(convId);
    setActiveCitation(null);
    await loadMessages(convId);
  };

  const handleNewConversation = async () => {
    const res = await api.createConversation('New Chat');
    await refreshConversations();
    setActiveConvId(res.conversation.id);
    setMessages([]);
    setActiveCitation(null);
  };

  const handleDeleteConversation = async (convId: string) => {
    await api.deleteConversation(convId);
    const remaining = await refreshConversations();
    if (activeConvId === convId) {
      if (remaining[0]) {
        setActiveConvId(remaining[0].id);
        await loadMessages(remaining[0].id);
      } else {
        setActiveConvId(null);
        setMessages([]);
      }
    }
  };

  const handleConfirmDeleteDoc = async () => {
    if (!deleteTargetDoc) return;
    setDeletingDoc(true);
    try {
      await api.deleteDocument(deleteTargetDoc.id);
      setSelectedDocIds((prev) =>
        prev.filter((id) => id !== deleteTargetDoc.id)
      );
      setDeleteTargetDoc(null);
      await refreshDocuments();
      if (activeConvId) {
        await loadMessages(activeConvId);
      }
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : 'Failed to delete document'
      );
    } finally {
      setDeletingDoc(false);
    }
  };

  const handleSendMessage = async (content: string) => {
    setBannerError(null);
    let convId = activeConvId;
    if (!convId) {
      const created = await api.createConversation('New Chat');
      convId = created.conversation.id;
      setActiveConvId(convId);
      await refreshConversations();
    }

    const tempUserMsg: ChatMessageDTO = {
      id: `temp-user-${Date.now()}`,
      conversation_id: convId,
      role: 'user',
      content,
      is_abstention: false,
      citations: [],
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, tempUserMsg]);

    setIsStreaming(true);
    setStreamingContent('');
    setStreamStage('searching');

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      await streamChatMessage(
        convId,
        {
          content,
          document_ids: selectedDocIds.length > 0 ? selectedDocIds : undefined,
        },
        {
          onStatus: (stage) => setStreamStage(stage),
          onToken: (delta) => setStreamingContent((prev) => prev + delta),
          onAbstention: () => {
            setStreamingContent('');
          },
          onReplaceWithAbstention: () => {
            setStreamingContent('');
          },
          onVerifiedCitations: () => {
            setStreamingContent('');
          },
          onError: (err) => {
            setBannerError(err.message);
          },
        },
        ac.signal
      );

      await loadMessages(convId);
      await refreshConversations();
    } catch (err) {
      if (!ac.signal.aborted) {
        setBannerError(
          err instanceof Error ? err.message : 'Chat streaming failed'
        );
      }
    } finally {
      setIsStreaming(false);
      setStreamingContent('');
      setStreamStage(null);
      abortRef.current = null;
    }
  };

  const handleLogout = async () => {
    await api.logout();
    router.push('/login');
  };

  if (loadingAuth || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
        Loading workspace...
      </div>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-slate-50">
      {bannerError && (
        <div className="bg-red-50 border-b border-red-200 px-4 py-2 text-xs text-red-700 flex items-center justify-between">
          <span>{bannerError}</span>
          <button
            onClick={() => setBannerError(null)}
            className="font-medium underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        <DocumentSidebar
          user={user}
          documents={documents}
          selectedDocIds={selectedDocIds}
          onToggleDocScope={(docId) =>
            setSelectedDocIds((prev) =>
              prev.includes(docId)
                ? prev.filter((id) => id !== docId)
                : [...prev, docId]
            )
          }
          onClearDocScope={() => setSelectedDocIds([])}
          onUploadFile={(file, targetDocId) =>
            void handleUploadFile(file, targetDocId)
          }
          onOpenOverview={(doc) => setOverviewDoc(doc)}
          onRequestDeleteDoc={(doc) => setDeleteTargetDoc(doc)}
          conversations={conversations}
          activeConvId={activeConvId}
          onSelectConversation={(id) => void handleSelectConversation(id)}
          onNewConversation={() => void handleNewConversation()}
          onDeleteConversation={(id) => void handleDeleteConversation(id)}
          onLogout={() => void handleLogout()}
          uploading={uploading}
        />

        <ChatPanel
          documents={documents}
          selectedDocIds={selectedDocIds}
          messages={messages}
          streamingContent={streamingContent}
          streamStage={streamStage}
          isStreaming={isStreaming}
          activeCitation={activeCitation}
          onSendMessage={(txt) => void handleSendMessage(txt)}
          onStopStreaming={() => abortRef.current?.abort()}
          onSelectCitation={(cit) => setActiveCitation(cit)}
        />

        <EvidenceDrawer
          citation={activeCitation}
          onClose={() => setActiveCitation(null)}
        />
      </div>

      {pendingConflict && (
        <VersionConflictModal
          filename={pendingConflict.file.name}
          existingTitle={pendingConflict.existingTitle}
          currentActiveVersion={pendingConflict.currentActiveVersion}
          onChoose={(mode) => {
            const file = pendingConflict.file;
            setPendingConflict(null);
            void handleUploadFile(file, undefined, mode);
          }}
          onCancel={() => setPendingConflict(null)}
        />
      )}

      {overviewDoc && (
        <DocumentOverviewModal
          doc={overviewDoc}
          onClose={() => setOverviewDoc(null)}
        />
      )}

      {deleteTargetDoc && (
        <DeleteConfirmModal
          title={deleteTargetDoc.title}
          deleting={deletingDoc}
          onConfirm={() => void handleConfirmDeleteDoc()}
          onCancel={() => setDeleteTargetDoc(null)}
        />
      )}
    </div>
  );
}
