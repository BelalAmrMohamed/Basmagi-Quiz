import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const dir = "../public/src/components/notification-center/";
const js = fs.readFileSync(new URL(dir + "notification-center.js", import.meta.url), "utf8");
const css = fs.readFileSync(new URL(dir + "notification-center.css", import.meta.url), "utf8");

test("the mark-all button, the title and the old delete button are gone", () => {
  for (const gone of ["nc-markall", "nc-title", "nc-del", "nc-head-count", "تحديد الكل كمقروء", "markAllRead"]) {
    assert.ok(!js.includes(gone), `js still has ${gone}`);
    assert.ok(!css.includes(gone), `css still has ${gone}`);
  }
});

test("opening the panel marks everything as read, keeping this session's highlight", () => {
  assert.match(js, /function open\(\) \{[\s\S]*?autoMarkRead\(\);/);
  assert.match(js, /call\(\{ action: "notifications-read-all" \}\)/);
  assert.match(js, /const isUnread = \(n\) => !n\.read_at \|\| fresh\.has\(n\.id\)/);
  assert.match(js, /closeMenu\(\);\r?\n\s*fresh = new Set\(\);/, "highlight ends when the panel closes");
});

test("tabs sit in the header; the row button is full width with the menu floating over it", () => {
  assert.match(js, /head\.append\(tabsEl, prefsLabel, gearBtn, closeBtn\)/);
  assert.match(js, /panel\.append\(head, listEl, footEl\)/);
  assert.match(css, /\.nc-item-main \{[^}]*width: 100%/);
  assert.match(css, /\.nc-kebab \{[^}]*position: absolute/);
});

test("the more menu offers hide / mute / hide-type, and only for types that can be muted", () => {
  for (const text of ["إخفاء هذا الإشعار", "كتم إشعارات", "إخفاء إشعارات", "إلغاء كتم إشعارات"]) assert.ok(js.includes(text), text);
  assert.match(js, /const label = TYPE_LABELS\[n\.type\];[\s\S]*?if \(label\) \{/);
  assert.match(js, /setTypeMode\(n\.type, "quiet", label\)/);
  assert.match(js, /setTypeMode\(n\.type, "off", label\)/);
});

test("saving a type from the menu cannot wipe the other muted types", () => {
  // prefs-set replaces both lists on the server, so the real lists are loaded first.
  assert.match(js, /if \(prefsState !== "ready"\) \{\r?\n\s*const cur = await call\(\{ action: "notifications-prefs-get" \}\);/);
});

test("styles follow the repo rules", () => {
  assert.ok(!css.includes("prefers-reduced-motion"));
  assert.ok(!/#[0-9a-f]{3,8}\b(?![^()]*\))/i.test(css.replace(/var\([^)]*\)/g, "")), "raw colors only appear as var() fallbacks");
});
