# AI Lab · 本地模型实验室

![AI Lab 横幅](docs/hero.png)

[![CI](https://github.com/kylin-feng/ai-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/kylin-feng/ai-lab/actions/workflows/ci.yml)
[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.110%2B-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Ollama](https://img.shields.io/badge/Ollama-local%20LLM-000000)](https://ollama.com/)
[![License](https://img.shields.io/badge/License-MIT-7C3AED.svg)](LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#贡献)

把本地 Ollama 模型摆进一个干净的聊天界面：模型列表、可用状态、推理参数和训练效果，一屏看完。后端是一个很薄的 FastAPI 代理，前端是零构建的单页应用。

![界面预览](docs/preview.png)

## 目录

- [功能](#功能)
- [架构](#架构)
- [环境要求](#环境要求)
- [安装](#安装)
- [配置](#配置)
- [使用](#使用)
- [模型注册表](#模型注册表)
- [API](#api)
- [项目结构](#项目结构)
- [测试与开发](#测试与开发)
- [常见问题](#常见问题)
- [安全说明](#安全说明)
- [贡献](#贡献)
- [License](#license)

## 功能

- **模型注册表**：用 JSON 描述模型，每次请求模型列表时通过 Ollama `/api/tags` 合并实时状态（5 秒超时）。
- **在线状态**：区分“Ollama 没运行”和“模型没 pull”，前端分别提示。
- **流式对话**：逐行转发 Ollama 的 NDJSON 流，逐字显示；上游失败或缺少 `done=true` 时返回明确错误，不再伪装成 200 空响应。
- **流式可控**：流式期间提供停止按钮；切换模型会 abort 当前请求，并保存已收到的内容。
- **错误可见**：错误横幅固定在聊天滚动区之外，长对话中也不会被滚出视口。
- **模型详情**：Base、Adapter、上下文长度、temperature 一屏展示。
- **训练效果**：支持记录 RL / LoRA 训练前后的 reward 与分项指标，零值不会算出 `Infinity`。
- **本地对话记录**：每个模型一份，存在浏览器 `localStorage`，刷新不丢；流式期间切换模型会安全收尾。
- **零前端构建**：`index.html` + 一个纯逻辑 `lib.js`，无 npm 构建、无打包；`package.json` 只用于运行 Node 测试。
- **本地优先**：默认只监听 `127.0.0.1`，模型和数据都在自己机器上。

## 架构

```mermaid
flowchart LR
    UI["浏览器<br/>frontend/index.html"] -->|GET /api/models| API["FastAPI<br/>backend/app.py"]
    UI -->|"POST /api/chat<br/>NDJSON 流"| API
    API -->|GET /api/tags| OLLAMA["Ollama<br/>localhost:11434"]
    API -->|"POST /api/chat<br/>stream=true"| OLLAMA
    API -->|静态文件| UI
```

一次对话的路径：

1. 前端请求 `/api/models`；后端读取 `models.json`，校验每条记录，再用 `/api/tags` 合并可用状态与大小。
2. 发送消息时，后端先校验请求体，建立到 Ollama 的上游连接并检查状态码，然后才开始返回流。
3. Ollama 的每一行 NDJSON 原样转发；中途断开或没收到 `done=true` 时补一行 `{"error": "..."}` 并记录日志。

## 环境要求

- Python 3.10+
- [Ollama](https://ollama.com/) 已安装并运行
- 至少一个本地模型，例如：

```bash
ollama pull qwen2.5:1.5b
```

- Node.js 18+：只在运行前端测试时需要，日常使用不需要 Node。

## 安装

```bash
git clone https://github.com/kylin-feng/ai-lab.git
cd ai-lab

python -m venv .venv
# Windows: .venv\Scripts\activate
source .venv/bin/activate

pip install -r requirements.txt
python backend/app.py
```

打开 <http://127.0.0.1:8420>。

Windows 也可以直接双击 `start.bat`：如果存在 `.venv` 或 `venv`，它会优先使用其中的 Python；随后检查 pydantic>=2 等依赖、轮询 Ollama、启动服务，等服务真正可访问后再打开浏览器。

## 配置

所有配置都通过环境变量读取，默认值如下：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `AI_LAB_OLLAMA_URL` | `http://localhost:11434` | Ollama 地址；可指向远程或自定义端口 |
| `AI_LAB_REGISTRY` | `backend/models.json` | 模型注册表路径；相对路径按仓库根目录解析 |
| `AI_LAB_FRONTEND_DIR` | `frontend` | 静态前端目录 |
| `AI_LAB_HOST` | `127.0.0.1` | 监听地址 |
| `AI_LAB_PORT` | `8420` | 监听端口 |

`.env.example` 列出了这些变量。项目不自动加载 `.env`，请在启动前导出，例如：

```bash
export AI_LAB_OLLAMA_URL=http://127.0.0.1:11434
export AI_LAB_PORT=8420
python backend/app.py
```

## 使用

1. 左侧选择模型；圆点绿色表示 Ollama 中已存在，灰色表示未 pull。
2. 底部输入问题，`Enter` 发送，`Shift+Enter` 换行；也可以点示例 prompt。
3. 右侧查看模型信息、推理参数和训练指标。
4. “清空对话”只清空当前模型的本地记录；对话默认只发送到本机 Ollama，若把 `AI_LAB_OLLAMA_URL` 指向远程地址，则会发送到该地址。

如果 Ollama 没有运行，左侧会显示离线横幅，输入框会提示先启动 `ollama serve`。

## 模型注册表

`backend/models.json` 是一个数组。每项必填 `id`、`ollama_name`、`display_name`：

```json
[
  {
    "id": "grpo-writer",
    "ollama_name": "grpo-writer",
    "display_name": "GRPO Writer",
    "description": "Qwen2.5-1.5B + GRPO LoRA，写作结构化 / 清晰度 / 简洁度强化训练",
    "base_model": "Qwen2.5-1.5B-Instruct",
    "adapter": "GRPO LoRA r16（已合并）",
    "params": { "temperature": 0.7, "num_ctx": 4096 },
    "training": {
      "reward_before": 2.234,
      "reward_after": 3.048,
      "steps": 60,
      "metrics": [
        { "name": "Structure", "before": 0.80, "after": 0.85 },
        { "name": "Clarity", "before": 1.00, "after": 1.00 }
      ]
    },
    "tags": ["writing", "local"]
  }
]
```

可选字段与默认值：

| 字段 | 默认 | 用途 |
| --- | --- | --- |
| `description` | `""` | 列表副标题与搜索 |
| `base_model` | `null` | 详情面板显示 `—` |
| `adapter` | `null` | 详情面板显示 `—` |
| `params` | `{}` | 直接作为 Ollama `options` 发送 |
| `training` | `null` | reward 与分项指标；字段缺失或格式不对时安全降级 |
| `tags` | `[]` | 第一个 tag 决定快捷 prompt 组 |

- `id` 必须唯一；重复或缺少必填字段时，`/api/models` 返回 503 并给出具体条目。
- 除上表外的自定义字段会原样返回给前端，便于扩展。
- `ollama_name` 可以带 tag（如 `qwen2.5:1.5b`）。不带 tag 时，后端会同时尝试 `<name>:latest` 和裸名，前端优先显示实际匹配到的 tag。
- 注册表里没有的模型不影响其它条目；Ollama 里没有的模型仍可查看详情，但不可发送。

## API

### `GET /api/models`

```json
{
  "models": [
    {
      "id": "grpo-writer",
      "ollama_name": "grpo-writer",
      "display_name": "GRPO Writer",
      "available": true,
      "size_bytes": 123456789,
      "resolved_name": "grpo-writer:latest",
      "params": { "temperature": 0.7, "num_ctx": 4096 }
    }
  ],
  "ollama_online": true,
  "ollama_error": null,
  "ollama_url": "http://localhost:11434"
}
```

注册表损坏或缺失时返回 `503`，body 中含可诊断的 `detail`。

### `POST /api/chat`

请求：

```json
{
  "model_id": "grpo-writer",
  "messages": [
    { "role": "user", "content": "你好" }
  ]
}
```

- `role` 只接受 `system` / `user` / `assistant`
- `messages` 至少 1 条、最多 200 条，总字符数不超过 200000
- 成功时返回 `application/x-ndjson`，逐行转发 Ollama 原始响应
- 上游不可达或返回 4xx/5xx 时返回 `502` JSON；注册表错误返回 `503`；未知 `model_id` 返回 `404`；非法 JSON 返回 `400`；字段校验失败返回 `422`

流一旦开始，HTTP 状态码已经是 200；中途失败、或流正常结束但没有 `done=true`，都会追加一行：

```json
{"error": "Ollama 流式响应在完成前结束，未收到 done=true"}
```

## 项目结构

```text
backend/
  __init__.py
  app.py              FastAPI 服务：模型列表 + 流式对话代理
  models.json         模型注册表
frontend/
  index.html          单页聊天界面
  lib.js              可离线测试的纯前端逻辑（转义、Markdown、格式化）
tests/
  __init__.py
  conftest.py         pytest 夹具与 Ollama 假响应
  test_app.py         后端测试（不联网、不连数据库）
  frontend.test.mjs   纯函数与 HTML 完整性测试（node --test）
  ui-dom.test.mjs     DOM stub 下的流式、滚动、错误横幅测试
.github/workflows/
  ci.yml              Python 3.10-3.12 矩阵 + Node 测试
docs/
  hero.png            README 横幅
  preview.png         界面截图
package.json          Node 测试入口（无运行时依赖）
requirements.txt      运行时依赖
requirements-dev.txt  测试与 lint 依赖
pyproject.toml        ruff / pytest 配置
start.bat             Windows 一键启动
.env.example          环境变量示例
LICENSE               MIT 许可证
.gitignore            缓存、虚拟环境与本地配置
```

## 测试与开发

测试全部离线：不连数据库、不访问网络、不需要 GPU，也不要求本机安装 Ollama。后端测试用 `TestClient` 加 monkeypatch 替换 `requests`，流式、上游失败和注册表错误都能复现。

```bash
pip install -r requirements-dev.txt

# Python 后端：注册表合并、校验、404/400/422/502/503、NDJSON 透传
python -m pytest -q

# 前端：纯函数、HTML 完整性，以及 DOM stub 下的流式/滚动/错误横幅
node --test tests/frontend.test.mjs tests/ui-dom.test.mjs

# 静态检查
python -m ruff check backend tests
python -m ruff format --check backend tests
```

CI（`.github/workflows/ci.yml`）会在 Python 3.10 / 3.11 / 3.12 上安装依赖、跑 ruff lint / format 和 pytest，并在 Node 20 上跑前端测试。

## 常见问题

**界面显示“Ollama 未运行”**

先运行 `ollama serve`，确认 `curl http://localhost:11434/api/tags` 有响应；如果 Ollama 在别的地址，设置 `AI_LAB_OLLAMA_URL`。

**模型显示“未在 Ollama 中找到”**

执行 `ollama pull <ollama_name 去掉 tag 的名字>`，并确认注册表里的 `ollama_name` 与 `ollama list` 输出一致。

**`/api/models` 返回 503 / 聊天区显示“后端错误”**

`models.json` 缺失、不是合法 JSON、条目缺字段或 `id` 重复，或者后端不可达。响应里的 `detail` 会显示在聊天区外的错误横幅；修好后点刷新按钮。只有 `/api/models` 正常返回 `ollama_online: false` 时才会显示“Ollama 未运行”。

**端口被占用**

换端口启动：

```bash
AI_LAB_PORT=9000 python backend/app.py
```

Windows 下 `start.bat` 也会读取 `AI_LAB_PORT`。

**流式回复很长时页面很卡**

流式期间只更新最后一条气泡，并用 `requestAnimationFrame` 节流；同一会话内只有原本在底部时才自动滚动，切换模型会跳到新会话的最新消息。

## 安全说明

- 默认只监听 `127.0.0.1`，没有登录鉴权，不要直接暴露到公网。
- 当前工作树不包含密钥、手机号或客户数据；本地配置放在环境变量里，`.env` 已被 `.gitignore` 忽略。历史提交中的旧界面/截图内容若需清除，必须由仓库所有者重写 Git 历史并 force-push。
- 模型输出按纯文本处理，经过 HTML 转义后再渲染，避免把模型输出当 HTML 执行。

## 贡献

欢迎提 Issue 或 PR。提交前请跑：

```bash
python -m pytest -q
node --test tests/frontend.test.mjs tests/ui-dom.test.mjs
python -m ruff check backend tests
python -m ruff format --check backend tests
```

## License

[MIT](LICENSE) © 2026 kylin-feng

---

如果它让你更方便地管理本地模型，点个 Star 支持一下。

[![Star](https://img.shields.io/github/stars/kylin-feng/ai-lab?style=social)](https://github.com/kylin-feng/ai-lab)