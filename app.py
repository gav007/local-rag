"""
Local RAG System — A friendly document Q&A system powered by Ollama.
Stores document chunks in SQLite with embeddings. Zero heavy dependencies.
"""

import os
import json
import math
import hashlib
import sqlite3
import threading
from pathlib import Path

from flask import (
    Flask, render_template, request, jsonify,
    Response, stream_with_context,
)
import requests as http_requests

# Optional document parsers — graceful degradation if missing
try:
    from pypdf import PdfReader
except ImportError:
    PdfReader = None

try:
    from docx import Document as DocxDocument
except ImportError:
    DocxDocument = None

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
BASE_DIR = Path(__file__).parent
UPLOAD_DIR = BASE_DIR / "uploads"
DB_PATH = BASE_DIR / "rag_store.db"
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://localhost:11434")

CHUNK_SIZE = 1000       # characters per chunk
CHUNK_OVERLAP = 200     # overlap between chunks

UPLOAD_DIR.mkdir(exist_ok=True)

ALLOWED_EXTENSIONS = {
    ".pdf", ".docx", ".txt", ".md", ".csv",
    ".py", ".js", ".ts", ".html", ".css", ".json", ".xml", ".yaml", ".yml",
    ".log", ".ini", ".cfg", ".toml", ".rst", ".tex",
}

# ---------------------------------------------------------------------------
# Vector Store (SQLite-backed, pure Python cosine similarity)
# ---------------------------------------------------------------------------

class VectorStore:
    def __init__(self, db_path: str):
        self.conn = sqlite3.connect(db_path, check_same_thread=False)
        self.lock = threading.Lock()
        self.conn.execute("""
            CREATE TABLE IF NOT EXISTS chunks (
                id          TEXT PRIMARY KEY,
                text        TEXT    NOT NULL,
                embedding   TEXT    NOT NULL,
                filename    TEXT    NOT NULL,
                chunk_index INTEGER NOT NULL
            )
        """)
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_chunks_filename ON chunks(filename)"
        )
        self.conn.commit()

    # -- writes --

    def add_chunks(self, chunks_data: list[dict]):
        with self.lock:
            self.conn.executemany(
                "INSERT OR REPLACE INTO chunks VALUES (?,?,?,?,?)",
                [
                    (c["id"], c["text"], json.dumps(c["embedding"]),
                     c["filename"], c["chunk_index"])
                    for c in chunks_data
                ],
            )
            self.conn.commit()

    def delete_document(self, filename: str):
        with self.lock:
            self.conn.execute("DELETE FROM chunks WHERE filename=?", (filename,))
            self.conn.commit()

    # -- reads --

    def search(self, query_embedding: list[float], n: int = 5) -> list[dict]:
        rows = self.conn.execute(
            "SELECT text, embedding, filename, chunk_index FROM chunks"
        ).fetchall()
        scored = []
        for text, emb_json, fname, cidx in rows:
            emb = json.loads(emb_json)
            score = _cosine_sim(query_embedding, emb)
            scored.append({
                "text": text,
                "filename": fname,
                "chunk_index": cidx,
                "score": round(score, 4),
            })
        scored.sort(key=lambda x: x["score"], reverse=True)
        return scored[:n]

    def get_documents(self) -> list[dict]:
        rows = self.conn.execute(
            "SELECT filename, COUNT(*), SUM(LENGTH(text)) "
            "FROM chunks GROUP BY filename ORDER BY filename"
        ).fetchall()
        return [
            {"filename": r[0], "chunks": r[1], "characters": r[2]}
            for r in rows
        ]

    def count(self) -> int:
        return self.conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0]


def _cosine_sim(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(x * x for x in b))
    return dot / (na * nb) if na and nb else 0.0


# ---------------------------------------------------------------------------
# Text extraction
# ---------------------------------------------------------------------------

def extract_text(filepath: str) -> str:
    ext = Path(filepath).suffix.lower()

    if ext == ".pdf":
        if PdfReader is None:
            raise ValueError("PDF support not installed. Run: pip install pypdf")
        return "\n\n".join(
            page.extract_text() or "" for page in PdfReader(filepath).pages
        )

    if ext == ".docx":
        if DocxDocument is None:
            raise ValueError("DOCX support not installed. Run: pip install python-docx")
        doc = DocxDocument(filepath)
        return "\n\n".join(p.text for p in doc.paragraphs if p.text.strip())

    if ext in ALLOWED_EXTENSIONS:
        return Path(filepath).read_text(encoding="utf-8", errors="ignore")

    raise ValueError(f"Unsupported file type: {ext}")


# ---------------------------------------------------------------------------
# Chunking
# ---------------------------------------------------------------------------

def chunk_text(text: str, size: int = CHUNK_SIZE, overlap: int = CHUNK_OVERLAP) -> list[str]:
    chunks: list[str] = []
    text = text.strip()
    if not text:
        return chunks

    start = 0
    while start < len(text):
        end = min(start + size, len(text))

        if end < len(text):
            # prefer paragraph break
            pb = text.rfind("\n\n", start + size // 2, end + 100)
            if pb > start:
                end = pb
            else:
                # fallback to sentence break
                sb = text.rfind(". ", start + size // 2, end + 50)
                if sb > start:
                    end = sb + 1

        chunk = text[start:end].strip()
        if chunk:
            chunks.append(chunk)

        if end >= len(text):
            break
        start = end - overlap

    return chunks


# ---------------------------------------------------------------------------
# Ollama helpers
# ---------------------------------------------------------------------------

def ollama_alive() -> bool:
    try:
        http_requests.get(f"{OLLAMA_URL}/api/tags", timeout=3)
        return True
    except Exception:
        return False


def ollama_models() -> list[str]:
    try:
        r = http_requests.get(f"{OLLAMA_URL}/api/tags", timeout=5)
        return sorted(m["name"] for m in r.json().get("models", []))
    except Exception:
        return []


def get_embeddings(texts: list[str], model: str = "nomic-embed-text") -> list[list[float]]:
    """Get embeddings in batches to avoid timeouts on large documents."""
    BATCH_SIZE = 25
    all_embeddings: list[list[float]] = []

    for i in range(0, len(texts), BATCH_SIZE):
        batch = texts[i : i + BATCH_SIZE]
        r = http_requests.post(
            f"{OLLAMA_URL}/api/embed",
            json={"model": model, "input": batch},
            timeout=300,
        )
        r.raise_for_status()
        all_embeddings.extend(r.json()["embeddings"])

    return all_embeddings


# ---------------------------------------------------------------------------
# Upload limits
# ---------------------------------------------------------------------------

MAX_PAGES = 100            # PDF page limit
MAX_FILE_SIZE_MB = 25      # raw file size limit
MAX_CHARS = 500_000        # extracted text character limit (~125 pages of prose)

# Background upload tracking
upload_jobs: dict[str, dict] = {}   # filename -> {status, progress, total, error}
upload_lock = threading.Lock()

# ---------------------------------------------------------------------------
# Flask application
# ---------------------------------------------------------------------------

app = Flask(__name__)
store = VectorStore(str(DB_PATH))


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/status")
def api_status():
    alive = ollama_alive()
    models = ollama_models() if alive else []
    return jsonify({
        "ollama": alive,
        "models": models,
        "total_chunks": store.count(),
        "total_documents": len(store.get_documents()),
        "formats": {"pdf": PdfReader is not None, "docx": DocxDocument is not None},
    })


@app.route("/api/documents")
def api_documents():
    return jsonify(store.get_documents())


@app.route("/api/documents/<path:filename>", methods=["DELETE"])
def api_delete_document(filename):
    store.delete_document(filename)
    fpath = UPLOAD_DIR / filename
    if fpath.exists():
        fpath.unlink()
    return jsonify({"ok": True})


@app.route("/api/upload", methods=["POST"])
def api_upload():
    if "file" not in request.files:
        return jsonify({"error": "No file provided"}), 400

    file = request.files["file"]
    if not file.filename:
        return jsonify({"error": "Empty filename"}), 400

    embed_model = request.form.get("embed_model", "nomic-embed-text")

    filepath = UPLOAD_DIR / file.filename
    file.save(str(filepath))

    # --- Guard: file size ---
    file_size_mb = filepath.stat().st_size / (1024 * 1024)
    if file_size_mb > MAX_FILE_SIZE_MB:
        filepath.unlink()
        return jsonify({
            "error": f"File too large ({file_size_mb:.1f} MB). "
                     f"Maximum is {MAX_FILE_SIZE_MB} MB."
        }), 400

    # --- Guard: PDF page count ---
    ext = filepath.suffix.lower()
    if ext == ".pdf" and PdfReader is not None:
        try:
            num_pages = len(PdfReader(str(filepath)).pages)
            if num_pages > MAX_PAGES:
                filepath.unlink()
                return jsonify({
                    "error": f"PDF has {num_pages} pages. Maximum is {MAX_PAGES} pages. "
                             f"Try splitting the PDF into smaller parts."
                }), 400
        except Exception:
            pass  # let extraction handle errors

    try:
        text = extract_text(str(filepath))
        if not text.strip():
            return jsonify({"error": "No text could be extracted from this file"}), 400

        # --- Guard: extracted text size ---
        if len(text) > MAX_CHARS:
            filepath.unlink()
            return jsonify({
                "error": f"Document text is too large ({len(text):,} characters). "
                         f"Maximum is {MAX_CHARS:,} characters (~100 pages). "
                         f"Try splitting the document into smaller parts."
            }), 400

        chunks = chunk_text(text)
        if not chunks:
            return jsonify({"error": "Document produced no chunks"}), 400

        # Track progress for the frontend
        fname = file.filename
        with upload_lock:
            upload_jobs[fname] = {
                "status": "processing",
                "progress": 0,
                "total": len(chunks),
                "error": None,
            }

        # Process in a background thread so the request returns immediately
        def _process():
            try:
                store.delete_document(fname)
                BATCH = 25
                total_stored = 0
                for batch_start in range(0, len(chunks), BATCH):
                    batch_chunks = chunks[batch_start : batch_start + BATCH]
                    embeddings = get_embeddings(batch_chunks, model=embed_model)

                    chunks_data = []
                    for j, (chunk, emb) in enumerate(zip(batch_chunks, embeddings)):
                        idx = batch_start + j
                        cid = hashlib.md5(
                            f"{fname}:{idx}:{chunk[:50]}".encode()
                        ).hexdigest()
                        chunks_data.append({
                            "id": cid,
                            "text": chunk,
                            "embedding": emb,
                            "filename": fname,
                            "chunk_index": idx,
                        })
                    store.add_chunks(chunks_data)
                    total_stored += len(chunks_data)

                    with upload_lock:
                        upload_jobs[fname]["progress"] = total_stored

                with upload_lock:
                    upload_jobs[fname]["status"] = "done"
                    upload_jobs[fname]["progress"] = total_stored

            except Exception as exc:
                with upload_lock:
                    upload_jobs[fname]["status"] = "error"
                    upload_jobs[fname]["error"] = str(exc)

        threading.Thread(target=_process, daemon=True).start()

        return jsonify({
            "ok": True,
            "filename": file.filename,
            "chunks": len(chunks),
            "characters": len(text),
            "background": True,
        })

    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@app.route("/api/upload/progress/<path:filename>")
def api_upload_progress(filename):
    with upload_lock:
        job = upload_jobs.get(filename)
    if not job:
        return jsonify({"status": "unknown"})
    return jsonify(job)


@app.route("/api/chat", methods=["POST"])
def api_chat():
    data = request.json or {}
    question = data.get("question", "").strip()
    if not question:
        return jsonify({"error": "Empty question"}), 400

    chat_model   = data.get("model", "llama3.2:3b")
    embed_model  = data.get("embed_model", "nomic-embed-text")
    use_rag      = data.get("use_rag", True)
    n_results    = data.get("n_results", 5)
    temperature  = data.get("temperature", 0.7)
    history      = data.get("history", [])

    # -- Retrieve context --
    sources = []
    context = ""

    if use_rag and store.count() > 0:
        try:
            q_emb = get_embeddings([question], model=embed_model)[0]
            results = store.search(q_emb, n=n_results)
            sources = results
            context = "\n\n---\n\n".join(
                f"[From: {r['filename']}]\n{r['text']}" for r in results
            )
        except Exception as exc:
            sources = [{"error": str(exc)}]

    # -- Build messages --
    if context:
        system_msg = (
            "You are a helpful assistant. Use the following context retrieved "
            "from the user's documents to answer their question. Cite which "
            "document(s) you draw from. If the context doesn't contain relevant "
            "information, say so honestly.\n\n"
            f"Context:\n{context}"
        )
    else:
        system_msg = "You are a helpful assistant."

    messages = [{"role": "system", "content": system_msg}]
    for m in history[-10:]:
        messages.append({"role": m["role"], "content": m["content"]})
    messages.append({"role": "user", "content": question})

    # -- Stream response --
    def generate():
        yield f"data: {json.dumps({'type': 'sources', 'sources': sources})}\n\n"

        try:
            resp = http_requests.post(
                f"{OLLAMA_URL}/api/chat",
                json={
                    "model": chat_model,
                    "messages": messages,
                    "stream": True,
                    "options": {"temperature": temperature},
                },
                stream=True,
                timeout=600,
            )
            resp.raise_for_status()

            for line in resp.iter_lines():
                if line:
                    chunk = json.loads(line)
                    if "message" in chunk:
                        token = chunk["message"].get("content", "")
                        if token:
                            yield f"data: {json.dumps({'type': 'token', 'content': token})}\n\n"
                    if chunk.get("done"):
                        yield f"data: {json.dumps({'type': 'done'})}\n\n"

        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'error': str(exc)})}\n\n"

    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    print()
    print("  Local RAG System")
    print("  ================")
    print(f"  Documents folder : {UPLOAD_DIR}")
    print(f"  Database         : {DB_PATH}")
    print(f"  Ollama endpoint  : {OLLAMA_URL}")
    print()
    print("  Open http://localhost:5000 in your browser")
    print()
    app.run(host="0.0.0.0", port=5000, debug=False)
