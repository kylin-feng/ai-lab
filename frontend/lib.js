/* Pure, DOM-free helpers shared by the AI Lab UI and the Node test suite. */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.AILab = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function escapeHtml(value) {
    if (value === null || value === undefined) return "";
    return String(value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* Tiny markdown-lite renderer for model output: headings, lists, code,
     paragraphs, inline code / bold / italic. Every user-controlled string is
     escaped before tags are added. */
  function mdToHtml(raw) {
    var codeBlocks = [];
    var text = String(raw == null ? "" : raw).replace(/\u0000/g, "\uFFFD");
    text = text.replace(/```([a-zA-Z0-9]*)\n([\s\S]*?)```/g, function (_, lang, code) {
      codeBlocks.push("<pre><code>" + escapeHtml(code.replace(/\n$/, "")) + "</code></pre>");
      return "\u0000CODEBLOCK" + (codeBlocks.length - 1) + "\u0000";
    });

    function inline(value) {
      var s = escapeHtml(value);
      s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
      s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
      return s;
    }

    var blocks = text.split(/\n{2,}/);
    var html = blocks.map(function (block) {
      block = block.trim();
      if (!block) return "";
      if (/^\u0000CODEBLOCK\d+\u0000$/.test(block)) return block;
      if (/^#{1,4}\s+/.test(block)) {
        return "<h4>" + inline(block.replace(/^#{1,4}\s+/, "")) + "</h4>";
      }
      var lines = block.split("\n");
      if (lines.every(function (line) { return /^\s*[-*]\s+/.test(line); })) {
        return "<ul>" + lines.map(function (line) {
          return "<li>" + inline(line.replace(/^\s*[-*]\s+/, "")) + "</li>";
        }).join("") + "</ul>";
      }
      if (lines.every(function (line) { return /^\s*\d+[.)]\s+/.test(line); })) {
        return "<ol>" + lines.map(function (line) {
          return "<li>" + inline(line.replace(/^\s*\d+[.)]\s+/, "")) + "</li>";
        }).join("") + "</ol>";
      }
      return "<p>" + inline(block).replace(/\n/g, "<br>") + "</p>";
    }).join("");

    html = html.replace(/\u0000CODEBLOCK(\d+)\u0000/g, function (_, index) {
      return codeBlocks[+index];
    });
    return html || "<p></p>";
  }

  function bytesToSize(value) {
    if (value === null || value === undefined || value === "") return "—";
    var n = Number(value);
    if (!isFinite(n)) return "—";
    var gb = n / 1024 / 1024 / 1024;
    if (gb >= 1) return gb.toFixed(1) + " GB";
    return (n / 1024 / 1024).toFixed(0) + " MB";
  }

  function formatFixed(value, digits) {
    if (value === null || value === undefined || value === "") return "—";
    var n = Number(value);
    if (!isFinite(n)) return "—";
    return n.toFixed(digits === undefined ? 2 : digits);
  }

  function formatRewardPct(before, after) {
    var b = Number(before);
    var a = Number(after);
    if (!isFinite(b) || !isFinite(a) || b === 0) return null;
    var pct = ((a - b) / b) * 100;
    return (pct >= 0 ? "+" : "") + pct.toFixed(1) + "%";
  }

  function displayOllamaTag(ollamaName, resolvedName) {
    if (resolvedName) return String(resolvedName);
    var name = ollamaName === null || ollamaName === undefined ? "" : String(ollamaName);
    if (!name) return "—";
    return name.indexOf(":") === -1 ? name + ":latest" : name;
  }

  function paramText(value) {
    return value === null || value === undefined || value === "" ? "—" : String(value);
  }

  function modelStatus(model, ollamaOnline) {
    if (!ollamaOnline) return "Ollama 未运行";
    return model && model.available ? "Available" : "Not found in Ollama";
  }

  return {
    escapeHtml: escapeHtml,
    mdToHtml: mdToHtml,
    bytesToSize: bytesToSize,
    formatFixed: formatFixed,
    formatRewardPct: formatRewardPct,
    displayOllamaTag: displayOllamaTag,
    paramText: paramText,
    modelStatus: modelStatus
  };
});