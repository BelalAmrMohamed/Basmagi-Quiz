import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function fakeJwt(payload) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
}

const store = new Map();
const trigger = { hidden: true, addEventListener() {}, setAttribute() {} };
const badge = { hidden: true, textContent: "" };
const mkEl = (tag) => ({
  tagName: tag.toUpperCase(),
  className: "",
  textContent: "",
  hidden: false,
  style: {},
  children: [],
  classList: { add() {}, remove() {}, toggle() {} },
  setAttribute() {},
  addEventListener() {},
  appendChild(c) { this.children.push(c); return c; },
  replaceChildren() {},
});

globalThis.sessionStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false }),
};
globalThis.document = {
  readyState: "complete",
  visibilityState: "hidden",
  head: mkEl("head"),
  body: mkEl("body"),
  createElement: mkEl,
  getElementById: (id) => (id === "notificationCenterItem" ? trigger : id === "notificationCenterBadge" ? badge : null),
  addEventListener() {},
  removeEventListener() {},
};
globalThis.fetch = async () => ({ ok: true, json: async () => ({ items: [], unread: 0, hasMore: false }) });

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => {
  const id = realSetInterval(...args);
  id?.unref?.();
  return id;
};

const { commitAdminToken, signOut } = await import("../public/src/shared/adminAuth.js");
const { initNotificationCenter } = await import("../public/src/components/notification-center/notification-center.js");

test("initNotificationCenter reveals #notificationCenterItem when admin session recovers without reload, and hides on sign-out", () => {
  initNotificationCenter();
  assert.equal(trigger.hidden, true, "hidden before admin session is present");

  commitAdminToken(fakeJwt({ id: "admin-1", email: "a@x.com", exp: Math.floor(Date.now() / 1000) + 3600 }));
  initNotificationCenter();
  assert.equal(trigger.hidden, false, "revealed once admin session recovers");

  signOut();
  initNotificationCenter();
  assert.equal(trigger.hidden, true, "hidden again after sign-out");
});

test("side-menu.js refreshAdminUI calls initNotificationCenter", () => {
  const src = readFileSync(new URL("../public/src/components/side-menu/side-menu.js", import.meta.url), "utf8");
  const block = src.match(/export function refreshAdminUI\(\)\s*\{[\s\S]*?\n\}/)?.[0] || "";
  assert.match(block, /initNotificationCenter\(\)/);
});
