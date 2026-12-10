import { ExternalServiceError } from '../../domain/errors.js';
import type {
  ILLMProvider,
  LLMRequest,
  LLMResponse,
  LLMStreamDelta,
} from './interfaces.js';

export type LlmProviderType = 'groq' | 'openai';

export interface OpenAICompatibleConfig {
  provider: LlmProviderType;
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

const BACKOFF_MS = [1500, 4000, 8000] as const;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('Aborted'));
      },
      { once: true }
    );
  });
}

function parseRetryAfterMs(headerVal: string | null, attempt: number): number {
  if (headerVal) {
    const secs = Number(headerVal);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(Math.ceil(secs * 1000) + 150, 15000);
    }
  }
  return BACKOFF_MS[attempt] ?? 8000;
}

export class OpenAICompatibleLLMClient implements ILLMProvider {
  constructor(private readonly config: OpenAICompatibleConfig) {}

  buildRequestBody(
    payload: LLMRequest,
    stream: boolean
  ): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: payload.messages,
      temperature: payload.temperature ?? 0.1,
      stream,
    };

    if (payload.maxTokens !== undefined) {
      body.max_tokens = payload.maxTokens;
    }

    // Scope Groq-specific reasoning_effort strictly to Groq provider + model family
    if (this.config.provider === 'groq') {
      if (this.config.model.includes('gpt-oss')) {
        body.reasoning_effort = 'low';
      } else if (this.config.model.includes('qwen3.8')) {
        body.reasoning_effort = 'none';
      }
    }

    return body;
  }

  private async fetchWithRetry(
    body: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Response> {
    const url = `${this.config.baseUrl.replace(/\/$/, '')}/chat/completions`;
    let lastError: unknown;

    for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
      const timeoutAc = new AbortController();
      const timer = setTimeout(() => timeoutAc.abort(), this.config.timeoutMs);
      const onParentAbort = () => timeoutAc.abort();
      signal?.addEventListener('abort', onParentAbort, { once: true });

      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: timeoutAc.signal,
        });

        clearTimeout(timer);
        signal?.removeEventListener('abort', onParentAbort);

        if ((res.status === 429 || res.status === 503) && attempt < BACKOFF_MS.length) {
          const waitMs = parseRetryAfterMs(
            res.headers.get('retry-after'),
            attempt
          );
          await sleep(waitMs, signal);
          continue;
        }

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new ExternalServiceError(
            `LLM provider (${this.config.provider}/${this.config.model}) returned HTTP ${res.status}: ${errText.slice(0, 300)}`,
            'LLM_UNAVAILABLE'
          );
        }

        return res;
      } catch (err) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onParentAbort);
        lastError = err;

        if (signal?.aborted) {
          throw new Error('LLM request aborted');
        }
        if (err instanceof ExternalServiceError) {
          throw err;
        }
        if (attempt < BACKOFF_MS.length) {
          await sleep(BACKOFF_MS[attempt] ?? 4000, signal);
          continue;
        }
      }
    }

    throw new ExternalServiceError(
      `LLM request failed after retries: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      'LLM_UNAVAILABLE'
    );
  }

  async complete(
    payload: LLMRequest,
    signal?: AbortSignal
  ): Promise<LLMResponse> {
    const body = this.buildRequestBody(payload, false);
    const res = await this.fetchWithRetry(body, signal);

    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
      };
    };

    const content = json.choices?.[0]?.message?.content ?? '';
    return {
      content,
      usage: json.usage,
    };
  }

  async *stream(
    payload: LLMRequest,
    signal?: AbortSignal
  ): AsyncIterable<LLMStreamDelta> {
    const body = this.buildRequestBody(payload, true);
    const res = await this.fetchWithRetry(body, signal);

    if (!res.body) {
      throw new ExternalServiceError(
        'LLM stream response missing body',
        'LLM_UNAVAILABLE'
      );
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (dataStr === '[DONE]') return;

          try {
            const parsed = JSON.parse(dataStr) as {
              choices?: Array<{
                delta?: {
                  content?: string | null;
                };
              }>;
            };
            const deltaContent = parsed.choices?.[0]?.delta?.content;
            if (typeof deltaContent === 'string' && deltaContent.length > 0) {
              yield { delta: deltaContent };
            }
          } catch {
            // Ignore malformed SSE keep-alive lines
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}
