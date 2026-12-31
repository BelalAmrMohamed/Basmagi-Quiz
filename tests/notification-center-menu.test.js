import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const dir = "../public/src/components/notification-center/";
const js = fs.readFileSync(new URL(dir + "notification-center.js", import.meta.url), "utf8");
const css = fs.readFileSync(new URL(dir + "notification-center.css", import.meta.url), "utf8");





test("saving a type from the menu cannot wipe the other muted types", () => {
  // prefs-set replaces both lists on the server, so the real lists are loaded first.
  assert.match(js, /if \(prefsState !== "ready"\) \{\r?\n\s*const cur = await call\(\{ action: "notifications-prefs-get" \}\);/);
});

