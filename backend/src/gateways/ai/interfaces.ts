export interface ChatMessageInput {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMRequest {
  messages: ChatMessageInput[];
  temperature?: number;
  maxTokens?: number;
}

export interface LLMResponse {
  content: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

export interface LLMStreamDelta {
  delta: string;
}

export interface ILLMProvider {
  complete(payload: LLMRequest, signal?: AbortSignal): Promise<LLMResponse>;
  stream(
    payload: LLMRequest,
    signal?: AbortSignal
  ): AsyncIterable<LLMStreamDelta>;
}

export interface IEmbeddingProvider {
  embedBatch(texts: string[], signal?: AbortSignal): Promise<number[][]>;
  embedQuery(text: string, signal?: AbortSignal): Promise<number[]>;
}

export interface RerankCandidate {
  id: string;
  text: string;
}

export interface RankedCandidate {
  id: string;
  index: number;
  score: number;
  logit: number;
}

export interface IRerankerProvider {
  readonly hardFloor: number;
  rerank(
    query: string,
    candidates: RerankCandidate[],
    topK: number,
    signal?: AbortSignal
  ): Promise<RankedCandidate[]>;
}
