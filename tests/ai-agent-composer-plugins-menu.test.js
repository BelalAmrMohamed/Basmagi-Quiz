import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body><button id='anchor'>إضافات</button></body></html>", {
    url: "http://localhost:8080/ai-agent",
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.window.innerWidth = 1280;
  globalThis.window.innerHeight = 800;
  return dom;
}

test("getMcpToolAccessMode / setMcpToolAccessMode persist cleanly", async () => {
  installDom();
  const { getMcpToolAccessMode, setMcpToolAccessMode } = await import(
    "../public/src/components/ai-agent/core/mcp-store.js"
  );
  assert.equal(getMcpToolAccessMode(), "eager");
  assert.equal(setMcpToolAccessMode("lazy"), "lazy");
  assert.equal(getMcpToolAccessMode(), "lazy");
  assert.equal(setMcpToolAccessMode("invalid"), "eager");
  assert.equal(getMcpToolAccessMode(), "eager");
});

test("createPluginsFlyout renders Claude-style cascading menu with switches and tool access", async () => {
  installDom();
  const { saveMcpServer, getMcpToolAccessMode } = await import(
    "../public/src/components/ai-agent/core/mcp-store.js"
  );
  const { createPluginsFlyout } = await import(
    "../public/src/components/ai-agent/components/composer-plugins-menu.js"
  );

  saveMcpServer({
    id: "srv-1",
    name: "Belal Amr MCP",
    slug: "belal",
    url: "https://example.com/mcp",
    enabled: true,
    tools: [{ name: "find_component", description: "Find a component" }],
    prompts: [{ name: "use_component", title: "Use component", description: "Use a UI component" }],
  });

  const anchor = document.getElementById("anchor");
  const invoked = [];
  const managed = [];
  const flyout = createPluginsFlyout(anchor, {
    onInvoke: (cmd) => invoked.push(cmd),
    onManage: (target) => managed.push(target),
    onAttachFile: () => {},
    onAttachPlatform: () => {},
  });

  // Main panel structure
  assert.ok(flyout.el.querySelector(".ai-plug-search__input"));
  assert.match(flyout.el.textContent, /الموصلات/);
  assert.match(flyout.el.textContent, /الملفات/);
  assert.match(flyout.el.textContent, /Use component/);
  assert.match(flyout.el.textContent, /إدارة الإضافات والمهارات/);

  // No raw chevron text arrows or emoji glyphs
  assert.ok(!/[‹›✋⊘]/.test(flyout.el.textContent));

  // Monogram badge shows "B" for Belal Amr MCP
  assert.equal(flyout.el.querySelector(".ai-plug-badge")?.textContent, "B");

  // Search filters list
  const search = flyout.el.querySelector(".ai-plug-search__input");
  search.value = "nonexistent-xyz";
  search.dispatchEvent(new window.Event("input"));
  assert.match(flyout.el.textContent, /لا توجد نتائج مطابقة/);
  search.value = "";
  search.dispatchEvent(new window.Event("input"));

  // Click Connectors row (opens Level 3 flyout on desktop)
  const connBtn = [...flyout.el.querySelectorAll(".ai-plug-row--sub")].find((b) =>
    b.textContent.includes("الموصلات")
  );
  connBtn.click();
  const connPanel = document.querySelector(".ai-plug-panel--connectors");
  assert.ok(connPanel, "Connectors flyout should open");

  // Real pill switch exists and toggles server off -> prompt disappears from Level 2
  const sw = connPanel.querySelector('[role="switch"]');
  assert.equal(sw.getAttribute("aria-checked"), "true");
  sw.click();
  assert.equal(sw.getAttribute("aria-checked"), "false");
  assert.ok(!flyout.el.textContent.includes("Use component"), "Disabled server prompts should hide");

  // Toggle back on -> prompt returns and clicking invokes it
  sw.click();
  assert.equal(sw.getAttribute("aria-checked"), "true");
  const promptRow = [...flyout.el.querySelectorAll(".ai-plug-row--item")].find((b) =>
    b.textContent.includes("Use component")
  );
  assert.ok(promptRow);
  promptRow.click();
  assert.equal(invoked.length, 1);
  assert.match(invoked[0], /use_component/);

  // Open Tool access flyout (Level 4) and switch to lazy
  const toolAccessBtn = connPanel.querySelector(".ai-plug-row--sub");
  toolAccessBtn.click();
  const accessPanel = document.querySelector(".ai-plug-panel--access");
  assert.ok(accessPanel, "Tool access flyout should open");
  const lazyOpt = [...accessPanel.querySelectorAll('[role="menuitemradio"]')][0];
  lazyOpt.click();
  assert.equal(getMcpToolAccessMode(), "lazy");

  // Footer manage button
  flyout.el.querySelector(".ai-plug-row--manage").click();
  assert.equal(managed.length, 1);

  // Clean destroy removes all cascading panels
  flyout.destroy();
  assert.equal(document.querySelectorAll(".ai-agent-flyout").length, 0);
});
