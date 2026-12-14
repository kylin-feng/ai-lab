"""Shared fixtures. Everything here runs offline: Ollama is always faked."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
import requests
from fastapi.testclient import TestClient

from backend import app as app_module


class FakeResponse:
    """Minimal stand-in for ``requests.Response`` used by the proxy."""

    def __init__(
        self,
        *,
        lines: list[bytes] | None = None,
        status_code: int = 200,
        payload: Any = None,
        text: str = "",
        stream_error: Exception | None = None,
        json_error: Exception | None = None,
    ) -> None:
        self._lines = list(lines or [])
        self.status_code = status_code
        self._payload = payload
        self.text = text
        self._stream_error = stream_error
        self._json_error = json_error
        self.closed = False

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code} Client Error", response=self)

    def json(self) -> Any:
        if self._json_error is not None:
            raise self._json_error
        if self._payload is not None:
            return self._payload
        return json.loads(self.text)

    def iter_lines(self):
        yield from self._lines
        if self._stream_error is not None:
            raise self._stream_error

    def close(self) -> None:
        self.closed = True


@pytest.fixture
def fake_response():
    return FakeResponse


@pytest.fixture
def registry_data() -> list[dict[str, Any]]:
    return [
        {
            "id": "alpha",
            "ollama_name": "alpha",
            "display_name": "Alpha",
            "description": "first model",
            "base_model": "Base-A",
            "adapter": None,
            "params": {"temperature": 0.5, "num_ctx": 2048},
            "tags": ["test"],
            "quantization": "Q4_K_M",
        },
        {
            "id": "beta",
            "ollama_name": "beta:7b",
            "display_name": "Beta",
            "description": "second model",
        },
    ]


@pytest.fixture
def settings(tmp_path: Path, registry_data: list[dict[str, Any]]) -> app_module.Settings:
    registry_path = tmp_path / "models.json"
    registry_path.write_text(json.dumps(registry_data), encoding="utf-8")
    frontend_dir = tmp_path / "frontend"
    frontend_dir.mkdir()
    (frontend_dir / "index.html").write_text(
        "<!DOCTYPE html><html><body>ok</body></html>", encoding="utf-8"
    )
    return app_module.Settings(
        ollama_url="http://ollama.invalid",
        registry_path=registry_path,
        frontend_dir=frontend_dir,
    )


@pytest.fixture
def client(settings: app_module.Settings) -> TestClient:
    return TestClient(app_module.create_app(settings))
