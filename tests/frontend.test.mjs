import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const lib = require("../frontend/lib.js");
const htmlPath = new URL("../frontend/index.html", import.meta.url);
const libPath = new URL("../frontend/lib.js", import.meta.url);

test("escapeHtml escapes every HTML-sensitive character", () => {
  assert.equal(lib.escapeHtml('<script>"x"&\'</script>'), "&lt;script&gt;&quot;x&quot;&amp;&#39;&lt;/script&gt;");
  assert.equal(lib.escapeHtml(null), "");
  assert.equal(lib.escapeHtml(undefined), "");
  assert.equal(lib.escapeHtml(0), "0");
});

test("mdToHtml renders headings, lists and inline markup", () => {
  assert.equal(lib.mdToHtml("hello"), "<p>hello</p>");
  assert.equal(lib.mdToHtml("## Title"), "<h4>Title</h4>");
  assert.equal(lib.mdToHtml("- a\n- b"), "<ul><li>a</li><li>b</li></ul>");
  assert.equal(lib.mdToHtml("1. a\n2. b"), "<ol><li>a</li><li>b</li></ol>");
  assert.equal(lib.mdToHtml("**bold**"), "<p><strong>bold</strong></p>");
  assert.equal(lib.mdToHtml("*italic*"), "<p><em>italic</em></p>");
  assert.equal(lib.mdToHtml("`code`"), "<p><code>code</code></p>");
});

test("mdToHtml renders fenced code blocks without injecting HTML", () => {
  const html = lib.mdToHtml("```js\nconst x = 1 < 2;\n```");
  assert.equal(html, "<pre><code>const x = 1 &lt; 2;</code></pre>");
});

test("mdToHtml escapes raw HTML and NUL characters", () => {
  const script = lib.mdToHtml("<script>alert(1)</script>");
  assert.ok(!script.includes("<script>"));
  assert.ok(script.includes("&lt;script&gt;"));

  const nul = lib.mdToHtml("a\u0000CODEBLOCK0\u0000b");
  assert.ok(!nul.includes("\u0000"));
  assert.ok(!nul.includes("<pre>"));
});

test("bytesToSize handles missing and real sizes", () => {
  assert.equal(lib.bytesToSize(null), "—");
  assert.equal(lib.bytesToSize(undefined), "—");
  assert.equal(lib.bytesToSize(""), "—");
  assert.equal(lib.bytesToSize(0), "0 MB");
  assert.equal(lib.bytesToSize(512 * 1024 * 1024), "512 MB");
  assert.equal(lib.bytesToSize(1536 * 1024 * 1024), "1.5 GB");
  assert.equal(lib.bytesToSize("nope"), "—");
});

test("formatFixed and formatRewardPct never emit NaN or Infinity", () => {
  assert.equal(lib.formatFixed(3.048, 3), "3.048");
  assert.equal(lib.formatFixed("2", 2), "2.00");
  assert.equal(lib.formatFixed(null, 2), "—");
  assert.equal(lib.formatFixed("abc", 2), "—");
  assert.equal(lib.formatRewardPct(2.234, 3.048), "+36.4%");
  assert.equal(lib.formatRewardPct(2, 1), "-50.0%");
  assert.equal(lib.formatRewardPct(0, 1), null);
  assert.equal(lib.formatRewardPct("x", 1), null);
});

test("displayOllamaTag prefers the resolved live name", () => {
  assert.equal(lib.displayOllamaTag("alpha", "alpha:latest"), "alpha:latest");
  assert.equal(lib.displayOllamaTag("alpha", null), "alpha:latest");
  assert.equal(lib.displayOllamaTag("beta:7b", null), "beta:7b");
  assert.equal(lib.displayOllamaTag(null, null), "—");
});

test("paramText and modelStatus cover optional registry fields", () => {
  assert.equal(lib.paramText(0), "0");
  assert.equal(lib.paramText(null), "—");
  assert.equal(lib.paramText(undefined), "—");
  assert.equal(lib.modelStatus(null, false), "Ollama 未运行");
  assert.equal(lib.modelStatus({ available: true }, true), "Available");
  assert.equal(lib.modelStatus({ available: false }, true), "Not found in Ollama");
});

test("index.html is a complete document without NUL bytes or personal data", () => {
  const raw = readFileSync(htmlPath);
  assert.ok(!raw.includes(0), "index.html still contains NUL bytes");

  const html = raw.toString("utf8");
  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.match(html, /<html lang="zh-CN">/);
  assert.match(html, /<meta name="viewport"/);
  assert.match(html, /<\/head>\s*<body>/);
  assert.match(html, /<\/body>\s*<\/html>\s*$/);
  assert.match(html, /<script src="lib\.js"><\/script>/);
  assert.match(html, /<div class="user-name">Local User<\/div>/);
  assert.match(html, /<div class="user-role">Local \/ Ollama<\/div>/);
  const oldHandle = ["Feng", "Q"].join("");
  const oldGpu = ["RTX", "4060", "Ti"].join(" ");
  const oldAvatar = [">", "FQ", "<"].join("");
  assert.ok(!html.includes(oldHandle));
  assert.ok(!html.includes(oldGpu));
  assert.ok(!html.includes(oldAvatar));
});

test("inline UI script parses and lib.js has no NUL bytes", () => {
  const html = readFileSync(htmlPath, "utf8");
  const match = html.match(/<script>\r?\n([\s\S]*?)\r?\n<\/script>/);
  assert.ok(match, "inline script block not found");
  assert.doesNotThrow(() => new vm.Script(match[1]));

  assert.ok(!readFileSync(libPath).includes(0));
});