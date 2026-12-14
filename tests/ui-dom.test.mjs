import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const lib = require("../frontend/lib.js");
const htmlPath = new URL("../frontend/index.html", import.meta.url);
const html = readFileSync(htmlPath, "utf8");
const inlineScript = html.match(/<script>\r?\n([\s\S]*?)\r?\n<\/script>/)[1];

const MODELS = [
  {
    id: "alpha",
    ollama_name: "alpha",
    display_name: "Alpha",
    description: "first",
    base_model: "Base-A",
    adapter: null,
    params: { temperature: 0.5 },
    tags: ["writing"],
    available: true,
    size_bytes: 1024,
    resolved_name: "alpha:latest"
  },
  {
    id: "beta",
    ollama_name: "beta",
    display_name: "Beta",
    description: "second",
    base_model: "Base-B",
    adapter: null,
    params: {},
    tags: ["analysis"],
    available: true,
    size_bytes: 2048,
    resolved_name: "beta:latest"
  }
];

class FakeElement {
  constructor(id) {
    this.id = id;
    this._innerHTML = "";
    this.listeners = {};
    this.attributes = {};
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.style = {};
    this.value = "";
    this.disabled = false;
    this.hidden = false;
    this.placeholder = "";
    this.textContent = "";
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.bubbles = [];
    this.items = [];
    this.chips = [];
  }

  set innerHTML(value) {
    this._innerHTML = String(value);
    this._indexChildren();
  }

  get innerHTML() {
    return this._innerHTML;
  }

  _indexChildren() {
    if (this.id === "chatCol") {
      const count = (this._innerHTML.match(/class="msg-row ai"/g) || []).length;
      this.bubbles = Array.from({ length: count }, (_, i) => new FakeElement(`bubble-${i}`));
    }
    if (this.id === "modelList") {
      const ids = [...this._innerHTML.matchAll(/data-id="([^"]*)"/g)].map((m) => m[1]);
      this.items = ids.map((id, i) => {
        const item = new FakeElement(`model-${i}`);
        item.attributes["data-id"] = id;
        return item;
      });
    }
    if (this.id === "quickChips") {
      const count = (this._innerHTML.match(/class="chip"/g) || []).length;
      this.chips = Array.from({ length: count }, (_, i) => new FakeElement(`chip-${i}`));
    }
  }

  querySelectorAll(selector) {
    if (selector === ".msg-row.ai .bubble") return this.bubbles;
    if (selector === ".model-item") return this.items;
    if (selector === ".chip") return this.chips;
    return [];
  }

  addEventListener(type, handler) {
    (this.listeners[type] ||= []).push(handler);
  }

  dispatch(type, event = {}) {
    for (const handler of this.listeners[type] || []) handler(event);
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  focus() {}

  insertAdjacentHTML() {}
}

function responseJson(data) {
  return {
    ok: true,
    status: 200,
    json: async () => data,
    text: async () => JSON.stringify(data),
    body: null
  };
}

function streamResponse(chunks) {
  let index = 0;
  const encoder = new TextEncoder();
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          read() {
            if (index < chunks.length) {
              return Promise.resolve({ done: false, value: encoder.encode(chunks[index++]) });
            }
            return Promise.resolve({ done: true });
          },
          cancel() { return Promise.resolve(); }
        };
      }
    }
  };
}

function failedResponse(status, detail) {
  return {
    ok: false,
    status,
    json: async () => ({ detail }),
    text: async () => JSON.stringify({ detail }),
    body: null
  };
}

function streamThenPending(chunks) {
  let index = 0;
  const encoder = new TextEncoder();
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          read() {
            if (index < chunks.length) {
              return Promise.resolve({ done: false, value: encoder.encode(chunks[index++]) });
            }
            return new Promise(() => {});
          },
          cancel() { return Promise.resolve(); }
        };
      }
    }
  };
}

function slowResponse() {
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          read() { return new Promise(() => {}); },
          cancel() { return Promise.resolve(); }
        };
      }
    }
  };
}

function createHarness(initialModels = MODELS) {
  const ids = [
    "app", "modelList", "chatCol", "chatScroll", "noticeStack", "topbarTitle",
    "topbarSub", "brandSub", "quickChips", "msgInput", "sendBtn", "stopBtn",
    "clearBtn", "detailPanel", "menuBtn", "detailBtn", "closeModelsBtn",
    "closeDetailBtn", "scrim", "searchInput", "refreshBtn"
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, new FakeElement(id)]));
  const storage = new Map();
  const rafQueue = [];
  let fetchImpl = async () => responseJson({
    models: initialModels,
    ollama_online: true,
    ollama_error: null,
    ollama_url: "http://localhost:11434"
  });
  let lastSignal = null;
  let pagehideHandler = null;

  function flushRaf() {
    const queue = rafQueue.splice(0);
    for (const callback of queue) callback();
  }

  const context = {
    console,
    AbortController,
    TextDecoder,
    TextEncoder,
    document: {
      getElementById(id) { return elements[id] ||= new FakeElement(id); }
    },
    localStorage: {
      getItem(key) { return storage.has(key) ? storage.get(key) : null; },
      setItem(key, value) { storage.set(key, String(value)); },
      removeItem(key) { storage.delete(key); }
    },
    fetch(url, options = {}) {
      lastSignal = options.signal || null;
      return fetchImpl(url, options);
    },
    requestAnimationFrame(callback) {
      rafQueue.push(callback);
      return rafQueue.length;
    },
    window: {
      AILab: lib,
      __AI_LAB_TEST__: true,
      addEventListener(type, handler) {
        if (type === "pagehide") pagehideHandler = handler;
      }
    }
  };
  context.window.window = context.window;
  vm.runInNewContext(inlineScript, context);

  return {
    api: context.window.AILabUI,
    elements,
    storage,
    setFetch(next) { fetchImpl = next; },
    getSignal() { return lastSignal; },
    firePagehide() { if (pagehideHandler) pagehideHandler({}); },
    flushRaf,
    async settle(rounds = 12) {
      for (let i = 0; i < rounds; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        flushRaf();
      }
    }
  };
}

function conversation(harness, chatId) {
  const raw = harness.storage.get(`ai-lab-chat-${chatId}`);
  return raw ? JSON.parse(raw) : [];
}

test("notice stack lives outside the scroll container", () => {
  assert.ok(html.indexOf('id="noticeStack"') < html.indexOf('id="chatScroll"'));
  assert.ok(html.indexOf('class="chat-scroll"') > html.indexOf('id="noticeStack"'));
});

test("renderMessages preserves scroll position and shows errors outside the scroller", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;
  const chatScroll = elements.chatScroll;

  api.state.conversations.alpha = Array.from({ length: 60 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: `message ${i}`
  }));
  chatScroll.scrollHeight = 5000;
  chatScroll.clientHeight = 500;

  chatScroll.scrollTop = 4450;
  api.renderMessages();
  assert.equal(chatScroll.scrollTop, 5000);

  chatScroll.scrollTop = 100;
  api.renderMessages();
  assert.equal(chatScroll.scrollTop, 100);

  api.state.errors.alpha = "upstream exploded";
  chatScroll.scrollTop = 100;
  api.renderMessages();
  assert.match(elements.noticeStack.innerHTML, /upstream exploded/);
  assert.ok(!elements.chatCol.innerHTML.includes("error-banner"));
  assert.equal(chatScroll.scrollTop, 100);
});

test("stream completion persists the assistant only after content and done", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => streamResponse([
    '{"message":{"content":"Hel"}}\n',
    '{"message":{"content":"lo"}}\n',
    '{"done":true}\n'
  ]));
  elements.msgInput.value = "hi";
  api.sendMessage();

  let saved = conversation(harness, "alpha");
  assert.deepEqual(saved.map((m) => m.role), ["user"]);
  assert.equal(api.state.streamingId, "alpha");
  assert.equal(elements.stopBtn.hidden, false);

  await harness.settle();
  saved = conversation(harness, "alpha");
  assert.deepEqual(saved.map((m) => m.role), ["user", "assistant"]);
  assert.equal(saved[1].content, "Hello");
  assert.equal(api.state.streamingId, null);
  assert.equal(elements.stopBtn.hidden, true);
  assert.equal(elements.noticeStack.innerHTML, "");
  assert.match(elements.chatCol.innerHTML, /Hello/);
});

test("done with empty content does not persist an empty assistant", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => streamResponse(['{"done":true}\n']));
  elements.msgInput.value = "hi";
  api.sendMessage();
  await harness.settle();

  assert.deepEqual(conversation(harness, "alpha").map((m) => m.role), ["user"]);
  assert.match(elements.noticeStack.innerHTML, /空回复/);
});

test("EOF without done surfaces an error and keeps partial content", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => streamResponse([
    '{"message":{"content":"partial"}}\n'
  ]));
  elements.msgInput.value = "hi";
  api.sendMessage();
  await harness.settle();

  assert.equal(api.state.streamingId, null);
  assert.match(api.state.errors.alpha, /done=true/);
  assert.match(elements.noticeStack.innerHTML, /done=true/);
  assert.match(elements.chatCol.innerHTML, /partial/);
});

test("stream error line surfaces in the notice stack and rolls back empty replies", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => streamResponse([
    '{"error":"ollama went away"}\n'
  ]));
  elements.msgInput.value = "hi";
  api.sendMessage();
  await harness.settle();

  assert.equal(api.state.streamingId, null);
  assert.match(elements.noticeStack.innerHTML, /ollama went away/);
  assert.deepEqual(conversation(harness, "alpha"), []);
  assert.equal(elements.msgInput.value, "hi");
});

test("selecting the current model does not abort; another model does", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => slowResponse());
  elements.msgInput.value = "hi";
  api.sendMessage();
  const signal = harness.getSignal();
  assert.ok(signal && !signal.aborted);

  api.selectModel("alpha");
  assert.equal(signal.aborted, false);
  assert.equal(api.state.streamingId, "alpha");

  api.selectModel("beta");
  assert.equal(signal.aborted, true);
  assert.equal(api.state.streamingId, null);
  assert.equal(api.state.activeId, "beta");
  assert.deepEqual(conversation(harness, "alpha").map((m) => m.role), ["user"]);
  assert.equal(elements.stopBtn.hidden, true);
});

test("stop button aborts the stream and drops an empty assistant placeholder", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => slowResponse());
  elements.msgInput.value = "hi";
  api.sendMessage();
  const signal = harness.getSignal();

  elements.stopBtn.dispatch("click");
  assert.equal(signal.aborted, true);
  assert.equal(api.state.streamingId, null);
  assert.deepEqual(conversation(harness, "alpha").map((m) => m.role), ["user"]);
  assert.equal(elements.stopBtn.hidden, true);
});

test("loadConv drops a trailing empty assistant and pagehide persists without it", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.storage.set("ai-lab-chat-alpha", JSON.stringify([
    { role: "user", content: "old" },
    { role: "assistant", content: "" }
  ]));
  delete api.state.conversations.alpha;
  assert.deepEqual(Array.from(api.loadConv("alpha"), (m) => m.role), ["user"]);

  harness.setFetch(async () => slowResponse());
  elements.msgInput.value = "new";
  api.sendMessage();
  harness.firePagehide();
  assert.deepEqual(conversation(harness, "alpha").map((m) => m.role), ["user", "user"]);
  api.stopStreaming();
});

test("non-object training degrades instead of breaking the detail panel", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  api.state.models[0].training = "not-an-object";
  api.selectModel("alpha");

  assert.match(elements.detailPanel.innerHTML, /训练效果/);
  assert.match(elements.detailPanel.innerHTML, /—/);
});

test("switching models starts B at the latest message, not A's scroll offset", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;
  const chatScroll = elements.chatScroll;

  api.state.conversations.alpha = Array.from({ length: 60 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: `alpha ${i}`
  }));
  api.state.conversations.beta = [
    { role: "user", content: "beta question" },
    { role: "assistant", content: "beta answer" }
  ];
  chatScroll.scrollHeight = 5000;
  chatScroll.clientHeight = 500;
  chatScroll.scrollTop = 100;

  api.selectModel("beta");
  assert.equal(api.state.activeId, "beta");
  assert.equal(chatScroll.scrollTop, chatScroll.scrollHeight);
});

test("backend load failure shows a backend error, not Ollama offline", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => {
    throw new Error("backend down");
  });
  api.loadModels();
  await harness.settle();

  assert.match(api.state.loadError, /backend down/);
  assert.match(elements.topbarSub.textContent, /后端错误/);
  assert.doesNotMatch(elements.topbarSub.textContent, /Ollama 未运行/);
  assert.match(elements.noticeStack.innerHTML, /backend down/);
  assert.equal(elements.sendBtn.disabled, true);
});

test("registry 503 detail is surfaced globally and marked as backend error", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => failedResponse(503, "registry broken"));
  api.loadModels();
  await harness.settle();

  assert.match(api.state.loadError, /registry broken/);
  assert.match(elements.noticeStack.innerHTML, /registry broken/);
  assert.match(elements.topbarSub.textContent, /后端错误/);
});

test("successful offline response keeps the Ollama-offline wording", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => responseJson({
    models: MODELS.map((model) => ({ ...model, available: false })),
    ollama_online: false,
    ollama_error: "connection refused",
    ollama_url: "http://localhost:11434"
  }));
  api.loadModels();
  await harness.settle();

  assert.equal(api.state.loadError, "");
  assert.match(elements.topbarSub.textContent, /Ollama 未运行/);
  assert.equal(elements.noticeStack.innerHTML, "");
});

test("stopping a whitespace-only reply does not leave an assistant bubble", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => streamThenPending(['{"message":{"content":"   "}}\n']));
  elements.msgInput.value = "hi";
  api.sendMessage();
  await harness.settle();
  assert.equal(api.state.streamingId, "alpha");

  elements.stopBtn.dispatch("click");
  assert.deepEqual(conversation(harness, "alpha").map((m) => m.role), ["user"]);
});

test("whitespace-only stream errors roll back the empty assistant", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => streamResponse([
    '{"message":{"content":"   "}}\n',
    '{"error":"upstream failed"}\n'
  ]));
  elements.msgInput.value = "hi";
  api.sendMessage();
  await harness.settle();

  assert.deepEqual(conversation(harness, "alpha"), []);
  assert.equal(elements.msgInput.value, "hi");
});

test("refreshing models updates topbar and quick chips", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => responseJson({
    models: [{
      ...MODELS[0],
      base_model: "Base-B",
      tags: ["analysis"]
    }, MODELS[1]],
    ollama_online: true,
    ollama_error: null,
    ollama_url: "http://localhost:11434"
  }));
  api.loadModels();
  await harness.settle();

  assert.equal(elements.topbarTitle.textContent, "Alpha");
  assert.match(elements.topbarSub.textContent, /Base-B/);
  assert.match(elements.quickChips.innerHTML, /帮我分析一下这个决策的利弊/);
});

test("refreshing models after the active model disappears selects the next one", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => responseJson({
    models: [MODELS[1]],
    ollama_online: true,
    ollama_error: null,
    ollama_url: "http://localhost:11434"
  }));
  api.loadModels();
  await harness.settle();

  assert.equal(api.state.activeId, "beta");
  assert.equal(elements.topbarTitle.textContent, "Beta");
  assert.match(elements.topbarSub.textContent, /Base-B/);
});

test("refreshing models to an empty list clears the topbar state", async () => {
  const harness = createHarness();
  await harness.settle();
  const { api, elements } = harness;

  harness.setFetch(async () => responseJson({
    models: [],
    ollama_online: true,
    ollama_error: null,
    ollama_url: "http://localhost:11434"
  }));
  api.loadModels();
  await harness.settle();

  assert.equal(api.state.activeId, null);
  assert.equal(elements.topbarTitle.textContent, "选择一个模型");
  assert.equal(elements.msgInput.disabled, true);
});