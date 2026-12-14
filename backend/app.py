"""AI Lab backend — a thin local proxy in front of Ollama.

Serves the frontend, exposes a model registry (``models.json`` merged with the
live Ollama state), and streams chat completions from Ollama.

Run: ``python app.py`` (or ``start.bat`` from the project root).

Environment variables:
    AI_LAB_OLLAMA_URL    Ollama base URL (default ``http://localhost:11434``)
    AI_LAB_REGISTRY      Path to ``models.json``
    AI_LAB_FRONTEND_DIR  Path to the static frontend directory
    AI_LAB_HOST          Bind host (default ``127.0.0.1``)
    AI_LAB_PORT          Bind port (default ``8420``)
"""

from __future__ import annotations

import json
import logging
import os
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import requests
import uvicorn
from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

LOGGER = logging.getLogger("ai_lab")

BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent
DEFAULT_REGISTRY = BASE_DIR / "models.json"
DEFAULT_FRONTEND_DIR = PROJECT_ROOT / "frontend"

MAX_MESSAGES = 200
MAX_TOTAL_CHARS = 200_000
OLLAMA_CONNECT_TIMEOUT = 5.0
OLLAMA_READ_TIMEOUT = 300.0


class RegistryError(RuntimeError):
    """The model registry on disk is missing or invalid."""


class Message(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str


class ChatRequest(BaseModel):
    model_id: str = Field(min_length=1, max_length=200)
    messages: list[Message] = Field(min_length=1, max_length=MAX_MESSAGES)

    @model_validator(mode="after")
    def _limit_total_characters(self) -> ChatRequest:
        total = sum(len(message.content) for message in self.messages)
        if total > MAX_TOTAL_CHARS:
            raise ValueError(f"messages exceed {MAX_TOTAL_CHARS} characters in total")
        return self


class ModelEntry(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str = Field(min_length=1)
    ollama_name: str = Field(min_length=1)
    display_name: str = Field(min_length=1)
    description: str = ""
    base_model: str | None = None
    adapter: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)
    training: Any = None
    tags: list[str] = Field(default_factory=list)


def _env_path(name: str, default: Path) -> Path:
    value = os.getenv(name)
    if not value:
        return default
    path = Path(value).expanduser()
    if not path.is_absolute():
        path = PROJECT_ROOT / path
    return path.resolve()


def _env_port(name: str, default: int) -> int:
    value = os.getenv(name)
    if not value:
        return default
    try:
        port = int(value)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer, got {value!r}") from exc
    if not 1 <= port <= 65535:
        raise RuntimeError(f"{name} must be between 1 and 65535, got {port}")
    return port


@dataclass(frozen=True)
class Settings:
    """Runtime configuration. Tests build this directly; deployments use env vars."""

    ollama_url: str = "http://localhost:11434"
    registry_path: Path = DEFAULT_REGISTRY
    frontend_dir: Path = DEFAULT_FRONTEND_DIR
    host: str = "127.0.0.1"
    port: int = 8420

    @classmethod
    def from_env(cls) -> Settings:
        return cls(
            ollama_url=os.getenv("AI_LAB_OLLAMA_URL", "http://localhost:11434").rstrip("/"),
            registry_path=_env_path("AI_LAB_REGISTRY", DEFAULT_REGISTRY),
            frontend_dir=_env_path("AI_LAB_FRONTEND_DIR", DEFAULT_FRONTEND_DIR),
            host=os.getenv("AI_LAB_HOST", "127.0.0.1"),
            port=_env_port("AI_LAB_PORT", 8420),
        )


def load_registry(path: Path = DEFAULT_REGISTRY) -> list[ModelEntry]:
    """Read and validate the model registry.

    Raises:
        RegistryError: the file is missing, not valid JSON, not a list, has
            invalid entries, or repeats an ``id``.
    """

    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        LOGGER.exception("Cannot read model registry %s", path)
        raise RegistryError(f"无法读取模型注册表 {path}: {exc}") from exc
    except UnicodeDecodeError as exc:
        LOGGER.exception("Model registry %s is not UTF-8", path)
        raise RegistryError(f"模型注册表不是 UTF-8 文本: {exc}") from exc

    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        LOGGER.exception("Model registry %s is not valid JSON", path)
        raise RegistryError(f"模型注册表不是合法 JSON: {exc}") from exc

    if not isinstance(data, list):
        LOGGER.error("Model registry %s must be a JSON array", path)
        raise RegistryError("模型注册表必须是 JSON 数组")

    entries: list[ModelEntry] = []
    for index, item in enumerate(data):
        try:
            entries.append(ModelEntry.model_validate(item))
        except ValidationError as exc:
            LOGGER.error("Model registry entry %d in %s is invalid", index + 1, path)
            raise RegistryError(f"模型注册表第 {index + 1} 项无效: {exc.errors()}") from exc

    seen: set[str] = set()
    for entry in entries:
        if entry.id in seen:
            LOGGER.error("Duplicate model id %r in %s", entry.id, path)
            raise RegistryError(f"模型注册表存在重复 id: {entry.id}")
        seen.add(entry.id)
    return entries


def ollama_tags(settings: Settings) -> tuple[dict[str, dict[str, Any]], str | None]:
    """Return live Ollama tags and a human-readable error when unreachable."""

    try:
        response = requests.get(f"{settings.ollama_url}/api/tags", timeout=OLLAMA_CONNECT_TIMEOUT)
        response.raise_for_status()
    except requests.HTTPError as exc:
        LOGGER.warning("Ollama /api/tags returned HTTP %s: %s", response.status_code, exc)
        return {}, f"Ollama /api/tags 返回 HTTP {response.status_code}: {exc}"
    except requests.RequestException as exc:
        LOGGER.warning("Ollama is unreachable at %s: %s", settings.ollama_url, exc)
        return {}, f"无法连接 Ollama ({settings.ollama_url}): {exc}"

    try:
        payload = response.json()
    except ValueError as exc:
        LOGGER.warning("Ollama /api/tags returned invalid JSON: %s", exc)
        return {}, f"Ollama /api/tags 返回了非 JSON 响应: {exc}"

    models = payload.get("models") if isinstance(payload, dict) else None
    if not isinstance(models, list):
        return {}, "Ollama /api/tags 响应缺少 models 数组"

    live: dict[str, dict[str, Any]] = {}
    for model in models:
        if isinstance(model, dict) and isinstance(model.get("name"), str):
            live[model["name"]] = model
    return live, None


def _match_live(
    entry: ModelEntry, live: dict[str, dict[str, Any]]
) -> tuple[dict[str, Any] | None, str | None]:
    """Match a registry name against Ollama's tags, tolerating a missing ``:latest``."""

    names = [entry.ollama_name]
    if ":" not in entry.ollama_name:
        names = [f"{entry.ollama_name}:latest", entry.ollama_name]
    for name in names:
        if name in live:
            return live[name], name
    return None, None


def _upstream_error(response: requests.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        text = (response.text or "").strip()
        return text[:500] or f"HTTP {response.status_code}"
    if isinstance(payload, dict):
        for key in ("error", "detail"):
            value = payload.get(key)
            if isinstance(value, str):
                return value
    return json.dumps(payload, ensure_ascii=False)[:500]


def _error_line(message: str) -> bytes:
    return (json.dumps({"error": message}, ensure_ascii=False) + "\n").encode("utf-8")


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the FastAPI app. Tests pass a ``Settings`` pointing at temp paths."""

    settings = settings or Settings.from_env()
    app = FastAPI(title="AI Lab", version="0.2.0")
    app.state.settings = settings

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        errors = exc.errors()
        if any(error.get("type") in {"json_invalid", "value_error.jsondecode"} for error in errors):
            return JSONResponse(status_code=400, content={"detail": "请求体不是合法 JSON"})
        cleaned = [
            {key: value for key, value in error.items() if key != "input"} for error in errors
        ]
        return JSONResponse(
            status_code=422,
            content={
                "detail": "请求参数校验失败",
                "errors": jsonable_encoder(cleaned),
            },
        )

    @app.get("/api/models")
    def list_models() -> JSONResponse:
        try:
            registry = load_registry(settings.registry_path)
        except RegistryError as exc:
            return JSONResponse(status_code=503, content={"detail": str(exc)})

        live, ollama_error = ollama_tags(settings)
        models = []
        for entry in registry:
            live_info, resolved_name = _match_live(entry, live)
            models.append(
                {
                    **entry.model_dump(),
                    "available": live_info is not None,
                    "size_bytes": live_info.get("size") if live_info else None,
                    "resolved_name": resolved_name,
                }
            )
        return JSONResponse(
            content={
                "models": models,
                "ollama_online": ollama_error is None,
                "ollama_error": ollama_error,
                "ollama_url": settings.ollama_url,
            }
        )

    @app.post("/api/chat")
    def chat(payload: ChatRequest) -> Response:
        try:
            registry = {entry.id: entry for entry in load_registry(settings.registry_path)}
        except RegistryError as exc:
            return JSONResponse(status_code=503, content={"detail": str(exc)})

        entry = registry.get(payload.model_id)
        if entry is None:
            return JSONResponse(
                status_code=404,
                content={"detail": f"unknown model_id: {payload.model_id}"},
            )

        upstream_payload = {
            "model": entry.ollama_name,
            "messages": [message.model_dump() for message in payload.messages],
            "stream": True,
            "options": entry.params,
        }

        try:
            upstream = requests.post(
                f"{settings.ollama_url}/api/chat",
                json=upstream_payload,
                stream=True,
                timeout=(OLLAMA_CONNECT_TIMEOUT, OLLAMA_READ_TIMEOUT),
            )
        except requests.RequestException as exc:
            LOGGER.exception("Cannot reach Ollama at %s", settings.ollama_url)
            return JSONResponse(
                status_code=502,
                content={"detail": f"无法连接 Ollama ({settings.ollama_url}): {exc}"},
            )

        if upstream.status_code >= 400:
            detail = _upstream_error(upstream)
            upstream.close()
            LOGGER.warning("Ollama returned HTTP %s: %s", upstream.status_code, detail)
            return JSONResponse(
                status_code=502,
                content={"detail": f"Ollama 返回 {upstream.status_code}: {detail}"},
            )

        def stream() -> Iterator[bytes]:
            saw_done = False
            saw_error = False
            interrupted = False
            try:
                for line in upstream.iter_lines():
                    if not line:
                        continue
                    try:
                        chunk = json.loads(line)
                    except (ValueError, TypeError):
                        chunk = None
                    if isinstance(chunk, dict):
                        if chunk.get("done") is True:
                            saw_done = True
                        if isinstance(chunk.get("error"), str):
                            saw_error = True
                    yield line + b"\n"
            except requests.RequestException as exc:
                interrupted = True
                LOGGER.exception("Ollama stream interrupted")
                yield _error_line(f"Ollama 流式响应中断: {exc}")
            finally:
                upstream.close()
            if not interrupted and not saw_done and not saw_error:
                LOGGER.warning("Ollama stream ended without a done=true line")
                yield _error_line("Ollama 流式响应在完成前结束，未收到 done=true")

        return StreamingResponse(stream(), media_type="application/x-ndjson")

    if settings.frontend_dir.is_dir():
        app.mount(
            "/",
            StaticFiles(directory=str(settings.frontend_dir), html=True),
            name="frontend",
        )
    else:
        LOGGER.warning("Frontend directory not found: %s", settings.frontend_dir)

    return app


app = create_app()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    runtime_settings = Settings.from_env()
    uvicorn.run(app, host=runtime_settings.host, port=runtime_settings.port)
