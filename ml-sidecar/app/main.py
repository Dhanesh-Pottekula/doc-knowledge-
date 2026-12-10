from contextlib import asynccontextmanager
from typing import List
from fastapi import FastAPI, File, UploadFile, HTTPException
from pydantic import BaseModel, Field

from app.ml_models import LocalMLRegistry, EMBEDDING_DIM
from app.pdf_extractor import (
    extract_structured_pdf,
    EncryptedPdfError,
    CorruptPdfError,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    LocalMLRegistry.load()
    yield


app = FastAPI(
    title="ViralLens ML & PDF Parser Sidecar",
    version="1.0.0",
    lifespan=lifespan,
)


class EmbedRequest(BaseModel):
    texts: List[str] = Field(..., max_length=256)
    is_query: bool = False


class RerankRequest(BaseModel):
    query: str = Field(..., min_length=1)
    passages: List[str] = Field(..., max_length=30)
    top_k: int = Field(default=20, ge=1, le=30)


@app.get("/health")
def health():
    return {
        "status": "ok",
        "embedding_dim": EMBEDDING_DIM,
        "reranker_ready": LocalMLRegistry.is_ready(),
    }


@app.post("/parse")
async def parse_pdf(file: UploadFile = File(...)):
    pdf_bytes = await file.read()
    try:
        return extract_structured_pdf(pdf_bytes, file.filename or "document.pdf")
    except EncryptedPdfError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except CorruptPdfError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Failed to parse PDF: {exc}") from exc


@app.post("/embed")
def embed(req: EmbedRequest):
    try:
        return LocalMLRegistry.embed_texts(req.texts, is_query=req.is_query)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/rerank")
def rerank(req: RerankRequest):
    try:
        results = LocalMLRegistry.rerank_passages(
            query=req.query, passages=req.passages, top_k=req.top_k
        )
        return {"results": results}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
