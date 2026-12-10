import type { AppEnv } from '../../config/env.js';
import type {
  IEmbeddingProvider,
  ILLMProvider,
  IRerankerProvider,
} from './interfaces.js';
import {
  OpenAICompatibleLLMClient,
  type LlmProviderType,
} from './openaiCompatibleLlmClient.js';
import { SidecarEmbeddingClient } from './sidecarEmbeddingClient.js';
import { SidecarRerankerClient } from './sidecarRerankerClient.js';

export interface AIProviders {
  chatLlm: ILLMProvider;
  helperLlm: ILLMProvider;
  evalJudgeLlm: ILLMProvider;
  embeddingProvider: IEmbeddingProvider;
  rerankerProvider: IRerankerProvider;
}

function createLlmForRole(
  env: AppEnv,
  provider: LlmProviderType,
  model: string
): ILLMProvider {
  if (provider === 'groq') {
    return new OpenAICompatibleLLMClient({
      provider: 'groq',
      baseUrl: env.GROQ_BASE_URL,
      apiKey: env.GROQ_API_KEY,
      model,
      timeoutMs: env.GROQ_TIMEOUT_MS,
    });
  }

  return new OpenAICompatibleLLMClient({
    provider: 'openai',
    baseUrl: env.OMNIROUTE_BASE_URL,
    apiKey: env.OMNIROUTE_API_KEY,
    model,
    timeoutMs: env.GROQ_TIMEOUT_MS,
  });
}

export function createAIProviders(env: AppEnv): AIProviders {
  return {
    chatLlm: createLlmForRole(env, env.CHAT_LLM_PROVIDER, env.CHAT_LLM_MODEL),
    helperLlm: createLlmForRole(
      env,
      env.HELPER_LLM_PROVIDER,
      env.HELPER_LLM_MODEL
    ),
    evalJudgeLlm: createLlmForRole(
      env,
      env.EVAL_JUDGE_PROVIDER,
      env.EVAL_JUDGE_MODEL
    ),
    embeddingProvider: new SidecarEmbeddingClient(env.ML_SIDECAR_URL, 64),
    rerankerProvider: new SidecarRerankerClient(
      env.ML_SIDECAR_URL,
      env.RERANK_HARD_FLOOR
    ),
  };
}
