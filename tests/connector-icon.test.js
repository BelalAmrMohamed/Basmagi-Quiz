import test from "node:test";
import assert from "node:assert/strict";
import { connectorMonogram, connectorTone, connectorNameForTool } from "../public/src/components/ai-agent/core/connector-icon.js";

test("a connector keeps one letter and colour everywhere, including its tool calls", () => {
  assert.equal(connectorMonogram("belal Amr MCP"), "B");
  const name = connectorNameForTool("mcp__belal_amr_mcp__find", [{ name: "Belal Amr MCP", slug: "belal_amr_mcp" }]);
  assert.equal(name, "Belal Amr MCP");
  assert.equal(connectorTone(name), connectorTone("Belal Amr MCP"));
  assert.equal(connectorNameForTool("create_quiz", []), "");
});
