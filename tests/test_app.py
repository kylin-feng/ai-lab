"""Offline regression tests for the FastAPI proxy."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import requests

from backend import app as app_module

REPO_ROOT = Path(__file__).resolve().parents[1]
CHAT_PAYLOAD = {
    "model_id": "alpha",
    "messages": [{"role": "user", "content": "hello"}],
}


def _tags_payload(*models: dict) -> dict:
    return {"models": list(models)}


# ---------------------------------------------------------------- /api/models


def test_models_returns_merged_registry_and_live_state(client, monkeypatch, fake_response):
    calls = {}
    upstream = fake_response(
        payload=_tags_payload(
            {"name": "alpha:latest", "size": 123456789},
            {"name": "beta:7b", "size": 987654321},
        )
    )

    def fake_get(url, timeout=None, **kwargs):
        calls["url"] = url
        calls["timeout"] = timeout
        return upstream

    monkeypatch.setattr(app_module.requests, "get", fake_get)

    response = client.get("/api/models")
    assert response.status_code == 200
    data = response.json()
    assert data["ollama_online"] is True
    assert data["ollama_error"] is None
    assert data["ollama_url"] == "http://ollama.invalid"
    assert calls["timeout"] == app_module.OLLAMA_CONNECT_TIMEOUT

    models = {model["id"]: model for model in data["models"]}
    assert models["alpha"]["available"] is True
    assert models["alpha"]["size_bytes"] == 123456789
    assert models["alpha"]["resolved_name"] == "alpha:latest"
    assert models["alpha"]["base_model"] == "Base-A"
    assert models["alpha"]["params"] == {"temperature": 0.5, "num_ctx": 2048}
    assert models["alpha"]["quantization"] == "Q4_K_M"
    assert models["beta"]["available"] is True
    assert models["beta"]["resolved_name"] == "beta:7b"
    assert models["beta"]["base_model"] is None
    assert models["beta"]["adapter"] is None
    assert models["beta"]["params"] == {}
    assert models["beta"]["tags"] == []


def test_models_marks_ollama_offline(client, monkeypatch):
    def fake_get(url, timeout=None, **kwargs):
        raise requests.ConnectionError("connection refused")

    monkeypatch.setattr(app_module.requests, "get", fake_get)

    response = client.get("/api/models")
    assert response.status_code == 200
    data = response.json()
    assert data["ollama_online"] is False
    assert "无法连接 Ollama" in data["ollama_error"]
    assert all(model["available"] is False for model in data["models"])
    assert all(model["size_bytes"] is None for model in data["models"])
    assert all(model["resolved_name"] is None for model in data["models"])


def test_models_reports_non_json_tags(client, monkeypatch, fake_response):
    monkeypatch.setattr(
        app_module.requests,
        "get",
        lambda *args, **kwargs: fake_response(json_error=ValueError("not json")),
    )

    data = client.get("/api/models").json()
    assert data["ollama_online"] is False
    assert "非 JSON" in data["ollama_error"]


def test_models_reports_upstream_http_error(client, monkeypatch, fake_response):
    monkeypatch.setattr(
        app_module.requests,
        "get",
        lambda *args, **kwargs: fake_response(status_code=500),
    )

    data = client.get("/api/models").json()
    assert data["ollama_online"] is False
    assert "HTTP 500" in data["ollama_error"]


def test_models_handles_live_entry_without_size(client, monkeypatch, fake_response):
    monkeypatch.setattr(
        app_module.requests,
        "get",
        lambda *args, **kwargs: fake_response(payload=_tags_payload({"name": "alpha:latest"})),
    )

    data = client.get("/api/models").json()
    alpha = next(model for model in data["models"] if model["id"] == "alpha")
    assert alpha["available"] is True
    assert alpha["size_bytes"] is None
    assert alpha["resolved_name"] == "alpha:latest"


def test_models_tolerates_non_object_training(client, settings, monkeypatch, fake_response):
    settings.registry_path.write_text(
        json.dumps(
            [
                {
                    "id": "gamma",
                    "ollama_name": "gamma",
                    "display_name": "Gamma",
                    "training": "not-an-object",
                }
            ]
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(
        app_module.requests,
        "get",
        lambda *args, **kwargs: fake_response(payload=_tags_payload()),
    )

    response = client.get("/api/models")
    assert response.status_code == 200
    model = response.json()["models"][0]
    assert model["id"] == "gamma"
    assert model["training"] == "not-an-object"


def test_models_registry_missing_returns_503(client, settings):
    settings.registry_path.unlink()
    response = client.get("/api/models")
    assert response.status_code == 503
    assert "无法读取模型注册表" in response.json()["detail"]


def test_models_non_utf8_registry_returns_503(client, settings):
    settings.registry_path.write_bytes(b"\xff\xfe\x00")
    response = client.get("/api/models")
    assert response.status_code == 503
    assert "UTF-8" in response.json()["detail"]


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        ("{broken", "不是合法 JSON"),
        ('{"id": "alpha"}', "必须是 JSON 数组"),
        ('[{"id": "alpha"}]', "第 1 项无效"),
        (
            (
                '[{"id": "dup", "ollama_name": "a", "display_name": "A"},'
                ' {"id": "dup", "ollama_name": "b", "display_name": "B"}]'
            ),
            "重复 id",
        ),
    ],
)
def test_models_invalid_registry_returns_503(client, settings, content, expected):
    settings.registry_path.write_text(content, encoding="utf-8")
    response = client.get("/api/models")
    assert response.status_code == 503
    assert expected in response.json()["detail"]


# ------------------------------------------------------------------ /api/chat


def test_unknown_model_returns_json_404(client, monkeypatch):
    def unexpected(*args, **kwargs):
        raise AssertionError("upstream must not be contacted for an unknown model")

    monkeypatch.setattr(app_module.requests, "post", unexpected)

    response = client.post(
        "/api/chat",
        json={"model_id": "nope", "messages": [{"role": "user", "content": "hi"}]},
    )
    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")
    assert response.json()["detail"] == "unknown model_id: nope"


def test_invalid_json_returns_400(client):
    response = client.post(
        "/api/chat",
        content="{not json",
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 400
    assert "合法 JSON" in response.json()["detail"]


@pytest.mark.parametrize(
    "payload",
    [
        {"model_id": "alpha", "messages": []},
        {"model_id": "alpha", "messages": "hello"},
        {"model_id": "alpha", "messages": [{"role": "tool", "content": "x"}]},
        {
            "model_id": "alpha",
            "messages": [{"role": "user", "content": "x"}] * (app_module.MAX_MESSAGES + 1),
        },
        {
            "model_id": "alpha",
            "messages": [{"role": "user", "content": "x" * (app_module.MAX_TOTAL_CHARS + 1)}],
        },
    ],
)
def test_chat_validation_returns_422(client, payload):
    response = client.post("/api/chat", json=payload)
    assert response.status_code == 422
    body = response.json()
    assert body["detail"] == "请求参数校验失败"
    assert isinstance(body["errors"], list) and body["errors"]
    assert all("input" not in error for error in body["errors"])


def test_chat_streams_upstream_ndjson(client, monkeypatch, fake_response):
    seen = {}
    lines = [
        b'{"message": {"content": "Hel"}}',
        b'{"message": {"content": "lo"}}',
        b'{"done": true}',
    ]
    upstream = fake_response(lines=lines)

    def fake_post(url, **kwargs):
        seen["url"] = url
        seen.update(kwargs)
        return upstream

    monkeypatch.setattr(app_module.requests, "post", fake_post)

    response = client.post("/api/chat", json=CHAT_PAYLOAD)

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/x-ndjson")
    assert response.content == b"".join(line + b"\n" for line in lines)
    assert seen["url"] == "http://ollama.invalid/api/chat"
    assert seen["json"]["model"] == "alpha"
    assert seen["json"]["messages"] == CHAT_PAYLOAD["messages"]
    assert seen["json"]["stream"] is True
    assert seen["json"]["options"] == {"temperature": 0.5, "num_ctx": 2048}
    assert seen["stream"] is True
    assert seen["timeout"] == (
        app_module.OLLAMA_CONNECT_TIMEOUT,
        app_module.OLLAMA_READ_TIMEOUT,
    )
    assert upstream.closed is True


def test_chat_upstream_unreachable_returns_502(client, monkeypatch):
    def fake_post(url, **kwargs):
        raise requests.ConnectionError("connection refused")

    monkeypatch.setattr(app_module.requests, "post", fake_post)

    response = client.post("/api/chat", json=CHAT_PAYLOAD)
    assert response.status_code == 502
    assert response.headers["content-type"].startswith("application/json")
    assert "无法连接 Ollama" in response.json()["detail"]


def test_chat_upstream_http_error_returns_502(client, monkeypatch, fake_response):
    upstream = fake_response(status_code=404, payload={"error": "model 'alpha' not found"})
    monkeypatch.setattr(app_module.requests, "post", lambda *args, **kwargs: upstream)

    response = client.post("/api/chat", json=CHAT_PAYLOAD)
    assert response.status_code == 502
    detail = response.json()["detail"]
    assert "404" in detail
    assert "model 'alpha' not found" in detail
    assert upstream.closed is True


def test_chat_stream_without_done_yields_error_line(client, monkeypatch, fake_response):
    upstream = fake_response(lines=[b'{"message": {"content": "partial"}}'])
    monkeypatch.setattr(app_module.requests, "post", lambda *args, **kwargs: upstream)

    response = client.post("/api/chat", json=CHAT_PAYLOAD)
    assert response.status_code == 200
    chunks = [line for line in response.content.split(b"\n") if line]
    assert chunks[0] == b'{"message": {"content": "partial"}}'
    error = json.loads(chunks[1])
    assert "未收到 done=true" in error["error"]
    assert upstream.closed is True


def test_chat_upstream_error_line_without_done_is_not_duplicated(
    client, monkeypatch, fake_response
):
    upstream = fake_response(lines=[b'{"error": "model not found"}'])
    monkeypatch.setattr(app_module.requests, "post", lambda *args, **kwargs: upstream)

    response = client.post("/api/chat", json=CHAT_PAYLOAD)
    chunks = [line for line in response.content.split(b"\n") if line]
    assert len(chunks) == 1
    assert json.loads(chunks[0])["error"] == "model not found"


def test_chat_stream_interruption_yields_error_line(client, monkeypatch, fake_response):
    upstream = fake_response(
        lines=[b'{"message": {"content": "partial"}}'],
        stream_error=requests.ConnectionError("reset by peer"),
    )
    monkeypatch.setattr(app_module.requests, "post", lambda *args, **kwargs: upstream)

    response = client.post("/api/chat", json=CHAT_PAYLOAD)
    assert response.status_code == 200
    chunks = [line for line in response.content.split(b"\n") if line]
    assert chunks[0] == b'{"message": {"content": "partial"}}'
    error = json.loads(chunks[1])
    assert "流式响应中断" in error["error"]
    assert upstream.closed is True


def test_chat_registry_error_returns_503(client, settings):
    settings.registry_path.write_text("{broken", encoding="utf-8")
    response = client.post("/api/chat", json=CHAT_PAYLOAD)
    assert response.status_code == 503
    assert "不是合法 JSON" in response.json()["detail"]


# -------------------------------------------------------------- configuration


def test_settings_from_env(monkeypatch):
    monkeypatch.setenv("AI_LAB_OLLAMA_URL", "http://127.0.0.1:9999/")
    monkeypatch.setenv("AI_LAB_REGISTRY", "backend/models.json")
    monkeypatch.setenv("AI_LAB_FRONTEND_DIR", "frontend")
    monkeypatch.setenv("AI_LAB_HOST", "0.0.0.0")
    monkeypatch.setenv("AI_LAB_PORT", "9000")

    settings = app_module.Settings.from_env()

    assert settings.ollama_url == "http://127.0.0.1:9999"
    assert settings.registry_path == (REPO_ROOT / "backend" / "models.json").resolve()
    assert settings.frontend_dir == (REPO_ROOT / "frontend").resolve()
    assert settings.host == "0.0.0.0"
    assert settings.port == 9000


def test_settings_rejects_invalid_port(monkeypatch):
    monkeypatch.setenv("AI_LAB_PORT", "not-a-port")
    with pytest.raises(RuntimeError, match="AI_LAB_PORT"):
        app_module.Settings.from_env()


# ------------------------------------------------------------- repository data


def test_static_frontend_is_served(client):
    response = client.get("/")
    assert response.status_code == 200
    assert "<!DOCTYPE html>" in response.text


def test_bundled_registry_is_valid():
    entries = app_module.load_registry(app_module.DEFAULT_REGISTRY)
    assert entries
    assert all(entry.id and entry.ollama_name for entry in entries)
    assert len({entry.id for entry in entries}) == len(entries)


def test_bundled_frontend_is_a_complete_document():
    raw = (REPO_ROOT / "frontend" / "index.html").read_bytes()
    assert raw.startswith(b"<!DOCTYPE html>")
    assert b'<html lang="zh-CN">' in raw
    assert b"</head>" in raw and b"<body>" in raw
    assert b"</body>" in raw and raw.rstrip().endswith(b"</html>")
    assert b"\x00" not in raw
    assert b'<script src="lib.js"></script>' in raw


def test_bundled_lib_has_no_nul_bytes():
    raw = (REPO_ROOT / "frontend" / "lib.js").read_bytes()
    assert b"\x00" not in raw
