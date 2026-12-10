import type { Pool } from 'pg';
import type { AppEnv } from './env.js';
import { createAppPool } from '../db/pool.js';
import { TenantTransactionManager } from '../db/tenantTx.js';
import { UserRepository } from '../repositories/userRepository.js';
import { DocumentRepository } from '../repositories/documentRepository.js';
import { DocumentVersionRepository } from '../repositories/documentVersionRepository.js';
import { ChunkRepository } from '../repositories/chunkRepository.js';
import { ChatRepository } from '../repositories/chatRepository.js';
import { LocalDiskStorage } from '../gateways/storage/localDiskStorage.js';
import { SidecarPdfParser } from '../gateways/parsers/sidecarPdfParser.js';
import { DocxParser } from '../gateways/parsers/docxParser.js';
import { PlainTextParser } from '../gateways/parsers/plainTextParser.js';
import { DocumentParserRegistry } from '../gateways/parsers/parserRegistry.js';
import { GroqLlmClient } from '../gateways/ai/groqLlmClient.js';
import { SidecarEmbeddingClient } from '../gateways/ai/sidecarEmbeddingClient.js';
import { SidecarRerankerClient } from '../gateways/ai/sidecarRerankerClient.js';
import type {
  IEmbeddingProvider,
  ILLMProvider,
  IRerankerProvider,
} from '../gateways/ai/interfaces.js';
import { HierarchicalTableChunker } from '../gateways/chunker/hierarchicalTableChunker.js';
import { AuthService } from '../services/authService.js';
import { PromptSafetyService } from '../services/promptSafetyService.js';
import { CitationVerifierService } from '../services/citationVerifierService.js';
import { IngestionPipelineService } from '../services/ingestionPipelineService.js';
import { DocumentService } from '../services/documentService.js';
import { RagOrchestratorService } from '../services/ragOrchestratorService.js';

export interface AppContainer {
  env: AppEnv;
  pool: Pool;
  txManager: TenantTransactionManager;
  chatLlm: ILLMProvider;
  helperLlm: ILLMProvider;
  embeddingProvider: IEmbeddingProvider;
  rerankerProvider: IRerankerProvider;
  userRepo: UserRepository;
  docRepo: DocumentRepository;
  versionRepo: DocumentVersionRepository;
  chunkRepo: ChunkRepository;
  chatRepo: ChatRepository;
  authService: AuthService;
  safetyService: PromptSafetyService;
  citationVerifier: CitationVerifierService;
  ingestionPipeline: IngestionPipelineService;
  documentService: DocumentService;
  ragOrchestrator: RagOrchestratorService;
}

export function createContainer(env: AppEnv): AppContainer {
  const pool = createAppPool(env.DATABASE_APP_URL);
  const txManager = new TenantTransactionManager(pool, env.APP_DB_USER);

  const chatLlm = new GroqLlmClient({
    baseUrl: env.GROQ_BASE_URL,
    apiKey: env.GROQ_API_KEY,
    model: env.GROQ_CHAT_MODEL,
    timeoutMs: env.GROQ_TIMEOUT_MS,
  });

  const helperLlm = new GroqLlmClient({
    baseUrl: env.GROQ_BASE_URL,
    apiKey: env.GROQ_API_KEY,
    model: env.GROQ_HELPER_MODEL,
    timeoutMs: env.GROQ_TIMEOUT_MS,
  });

  const embeddingProvider = new SidecarEmbeddingClient(env.ML_SIDECAR_URL, 64);
  const rerankerProvider = new SidecarRerankerClient(
    env.ML_SIDECAR_URL,
    env.RERANK_HARD_FLOOR
  );

  const userRepo = new UserRepository();
  const docRepo = new DocumentRepository();
  const versionRepo = new DocumentVersionRepository();
  const chunkRepo = new ChunkRepository();
  const chatRepo = new ChatRepository();

  const fileStorage = new LocalDiskStorage(env.STORAGE_ROOT);
  const parserRegistry = new DocumentParserRegistry([
    new SidecarPdfParser(env.ML_SIDECAR_URL, 60000),
    new DocxParser(),
    new PlainTextParser(),
  ]);

  const safetyService = new PromptSafetyService();
  const citationVerifier = new CitationVerifierService(safetyService);
  const chunker = new HierarchicalTableChunker(helperLlm);

  const authService = new AuthService(txManager, userRepo, env.JWT_SECRET);
  const ingestionPipeline = new IngestionPipelineService(
    txManager,
    fileStorage,
    parserRegistry,
    chunker,
    embeddingProvider,
    versionRepo,
    chunkRepo,
    safetyService
  );
  const documentService = new DocumentService(
    txManager,
    docRepo,
    versionRepo,
    chatRepo,
    fileStorage,
    ingestionPipeline
  );
  const ragOrchestrator = new RagOrchestratorService(
    txManager,
    chunkRepo,
    chatRepo,
    embeddingProvider,
    rerankerProvider,
    chatLlm,
    helperLlm,
    safetyService,
    citationVerifier
  );

  return {
    env,
    pool,
    txManager,
    chatLlm,
    helperLlm,
    embeddingProvider,
    rerankerProvider,
    userRepo,
    docRepo,
    versionRepo,
    chunkRepo,
    chatRepo,
    authService,
    safetyService,
    citationVerifier,
    ingestionPipeline,
    documentService,
    ragOrchestrator,
  };
}
