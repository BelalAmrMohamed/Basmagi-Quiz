import test from "node:test";
import assert from "node:assert/strict";

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), get _m() { return m; } }; };
globalThis.localStorage = mem();
globalThis.sessionStorage = mem();

const A = await import("../public/src/shared/adminAccounts.js");
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwtFor = (email, isOwner = false) => `${b64({ alg: "HS256" })}.${b64({ role: "admin", email, isOwner })}.sig`;
const sess = (email) => ({ access_token: "at-" + email, refresh_token: "rt-" + email, user: { email } });

test("only verified admin accounts enter the registry", () => {
  assert.equal(A.upsertAccount(sess("a@x.com")), false);
  assert.equal(A.upsertAccount(sess("a@x.com"), jwtFor("b@x.com")), false, "jwt email must match");
  assert.equal(A.upsertAccount(sess("a@x.com"), jwtFor("a@x.com")), true);
  assert.equal(A.upsertAccount(sess("a@x.com")), true, "known account: tokens refresh");
});

test("per-user state follows the account, preferences do not", () => {
  localStorage.setItem("quiz_theme_pref", "dark");
  localStorage.setItem("username", "Alice");
  A.activateAccount("a@x.com");
  A.upsertAccount(sess("b@x.com"), jwtFor("b@x.com", true));
  const { swapped } = A.activateAccount("b@x.com");
  assert.equal(swapped, true);
  assert.equal(localStorage.getItem("username"), null, "B starts clean");
  localStorage.setItem("username", "Bob");
  A.activateAccount("a@x.com");
  assert.equal(localStorage.getItem("username"), "Alice");
  A.activateAccount("b@x.com");
  assert.equal(localStorage.getItem("username"), "Bob");
  assert.equal(localStorage.getItem("quiz_theme_pref"), "dark");
});

test("sign-out keeps the state owner so the next account does not inherit it", () => {
  A.removeAccount("b@x.com");
  assert.equal(A.getActiveEmail(), null);
  A.upsertAccount(sess("c@x.com"), jwtFor("c@x.com"));
  A.activateAccount("c@x.com");
  assert.equal(localStorage.getItem("username"), null);
});

test("device id is stable and valid", () => {
  const id = A.getDeviceId();
  assert.match(id, /^[A-Za-z0-9_-]{8,100}$/);
  assert.equal(A.getDeviceId(), id);
});
