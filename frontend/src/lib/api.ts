import type {
  ApiErrorEnvelope,
  AuthUserDTO,
  ChatMessageDTO,
  ConversationDTO,
  DocumentVersionDTO,
  DocumentWithActiveVersionDTO,
  UploadOutcomeDTO,
  VerifiedCitationDTO,
} from './types';

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
  }
}

async function apiFetch<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init.body instanceof FormData
        ? {}
        : { 'Content-Type': 'application/json' }),
      ...init.headers,
    },
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiErrorEnvelope | null;
    if (body?.error) {
      throw new ApiClientError(
        res.status,
        body.error.code,
        body.error.message,
        body.error.details
      );
    }
    throw new ApiClientError(res.status, 'HTTP_ERROR', `HTTP ${res.status}`);
  }

  return (await res.json()) as T;
}

export const api = {
  signup: (email: string, password: string) =>
    apiFetch<{ user: AuthUserDTO }>('/api/v1/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  login: (email: string, password: string) =>
    apiFetch<{ user: AuthUserDTO }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  logout: () =>
    apiFetch<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),

  me: () => apiFetch<{ user: AuthUserDTO }>('/api/v1/auth/me'),

  listDocuments: () =>
    apiFetch<{ documents: DocumentWithActiveVersionDTO[] }>('/api/v1/documents'),

  uploadDocument: (
    file: File,
    opts?: {
      target_document_id?: string;
      conflict_mode?: 'new_version' | 'separate_document';
    }
  ) => {
    const form = new FormData();
    form.append('file', file);
    if (opts?.target_document_id) {
      form.append('target_document_id', opts.target_document_id);
    }
    if (opts?.conflict_mode) {
      form.append('conflict_mode', opts.conflict_mode);
    }
    return apiFetch<UploadOutcomeDTO>('/api/v1/documents/upload', {
      method: 'POST',
      body: form,
    });
  },

  getDocumentVersions: (docId: string) =>
    apiFetch<{ versions: DocumentVersionDTO[] }>(
      `/api/v1/documents/${docId}/versions`
    ),

  deleteDocument: (docId: string) =>
    apiFetch<{ deleted: true; citations_scrubbed: number }>(
      `/api/v1/documents/${docId}`,
      { method: 'DELETE' }
    ),

  listConversations: () =>
    apiFetch<{ conversations: ConversationDTO[] }>('/api/v1/chats'),

  createConversation: (title?: string) =>
    apiFetch<{ conversation: ConversationDTO }>('/api/v1/chats', {
      method: 'POST',
      body: JSON.stringify(title ? { title } : {}),
    }),

  getMessages: (convId: string) =>
    apiFetch<{ messages: ChatMessageDTO[] }>(`/api/v1/chats/${convId}/messages`),

  deleteConversation: (convId: string) =>
    apiFetch<{ deleted: true }>(`/api/v1/chats/${convId}`, {
      method: 'DELETE',
    }),
};

export interface StreamChatHandlers {
  onStatus?: (stage: 'searching' | 'reranking' | 'generating') => void;
  onToken?: (delta: string) => void;
  onAbstention?: (payload: { message_id: string; content: string }) => void;
  onReplaceWithAbstention?: (payload: {
    message_id: string;
    content: string;
  }) => void;
  onVerifiedCitations?: (payload: {
    message_id: string;
    final_content: string;
    citations: VerifiedCitationDTO[];
  }) => void;
  onDone?: (payload: {
    message_id: string;
    telemetry: Record<string, unknown>;
  }) => void;
  onError?: (payload: { code: string; message: string }) => void;
}

export async function streamChatMessage(
  convId: string,
  body: { content: string; document_ids?: string[] },
  handlers: StreamChatHandlers,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`/api/v1/chats/${convId}/messages`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as ApiErrorEnvelope | null;
    throw new ApiClientError(
      res.status,
      errBody?.error?.code ?? 'STREAM_ERROR',
      errBody?.error?.message ?? `HTTP ${res.status}`
    );
  }

  if (!res.body) {
    throw new Error('Missing SSE stream body');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchEvent = (eventName: string, dataStr: string): void => {
    try {
      const parsed = JSON.parse(dataStr) as Record<string, unknown>;
      switch (eventName) {
        case 'status':
          handlers.onStatus?.(
            parsed.stage as 'searching' | 'reranking' | 'generating'
          );
          break;
        case 'token':
          handlers.onToken?.(String(parsed.delta ?? ''));
          break;
        case 'abstention':
          handlers.onAbstention?.(
            parsed as { message_id: string; content: string }
          );
          break;
        case 'replace_with_abstention':
          handlers.onReplaceWithAbstention?.(
            parsed as { message_id: string; content: string }
          );
          break;
        case 'verified_citations':
          handlers.onVerifiedCitations?.(
            parsed as {
              message_id: string;
              final_content: string;
              citations: VerifiedCitationDTO[];
            }
          );
          break;
        case 'done':
          handlers.onDone?.(
            parsed as {
              message_id: string;
              telemetry: Record<string, unknown>;
            }
          );
          break;
        case 'error':
          handlers.onError?.(parsed as { code: string; message: string });
          break;
      }
    } catch {
      // Ignore malformed SSE event payload
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      const lines = frame.split('\n');
      let eventName = 'message';
      let dataStr = '';
      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataStr += line.slice(5).trim();
        }
      }
      if (dataStr) {
        dispatchEvent(eventName, dataStr);
      }
    }
  }
}
