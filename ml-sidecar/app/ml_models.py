import math
from typing import List, Dict, Any, Optional
from fastembed import TextEmbedding
from fastembed.rerank.cross_encoder import TextCrossEncoder


EMBEDDING_MODEL_NAME = "BAAI/bge-small-en-v1.5"
RERANKER_MODEL_NAME = "Xenova/ms-marco-MiniLM-L-6-v2"
EMBEDDING_DIM = 384
BGE_QUERY_PREFIX = "Represent this sentence for searching relevant passages: "


def _sigmoid(logit: float) -> float:
    if logit >= 0:
        z = math.exp(-logit)
        return 1.0 / (1.0 + z)
    else:
        z = math.exp(logit)
        return z / (1.0 + z)


class LocalMLRegistry:
    """Singleton registry holding warm ONNX embedding and cross-encoder models."""

    _embedder: Optional[TextEmbedding] = None
    _reranker: Optional[TextCrossEncoder] = None

    @classmethod
    def load(cls) -> None:
        if cls._embedder is None:
            cls._embedder = TextEmbedding(model_name=EMBEDDING_MODEL_NAME)
        if cls._reranker is None:
            cls._reranker = TextCrossEncoder(model_name=RERANKER_MODEL_NAME)

    @classmethod
    def is_ready(cls) -> bool:
        return cls._embedder is not None and cls._reranker is not None

    @classmethod
    def embed_texts(cls, texts: List[str], is_query: bool = False) -> Dict[str, Any]:
        if cls._embedder is None:
            cls.load()
        assert cls._embedder is not None

        if not texts:
            return {"vectors": [], "dim": EMBEDDING_DIM}

        if len(texts) > 256:
            raise ValueError("Batch size exceeds maximum of 256 texts")

        prepared = [
            f"{BGE_QUERY_PREFIX}{t}" if is_query else t
            for t in texts
        ]
        vectors = [vec.tolist() for vec in cls._embedder.embed(prepared)]
        return {"vectors": vectors, "dim": EMBEDDING_DIM}

    @classmethod
    def rerank_passages(
        cls, query: str, passages: List[str], top_k: int = 20
    ) -> List[Dict[str, Any]]:
        if cls._reranker is None:
            cls.load()
        assert cls._reranker is not None

        if not passages:
            return []

        if len(passages) > 30:
            raise ValueError("Passages count exceeds maximum of 30")

        raw_scores = list(cls._reranker.rerank(query, passages))
        results: List[Dict[str, Any]] = []
        for idx, logit_val in enumerate(raw_scores):
            logit = float(logit_val)
            results.append({
                "index": idx,
                "logit": logit,
                "score": _sigmoid(logit),
            })

        results.sort(key=lambda item: item["score"], reverse=True)
        return results[: max(1, min(top_k, len(results)))]
