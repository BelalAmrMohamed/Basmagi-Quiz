import test from "node:test";
import assert from "node:assert/strict";

// localStorage that refuses writes past a size budget, like a full browser quota.
function quotaStorage(limit) {
  const m = new Map();
  const size = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => {
      const next = size() - (m.has(k) ? m.get(k).length + k.length : 0) + k.length + String(v).length;
      if (next > limit) throw new DOMException("quota", "QuotaExceededError");
      m.set(k, String(v));
    },
    removeItem: (k) => m.delete(k),
  };
}
globalThis.localStorage = quotaStorage(4000);
globalThis.sessionStorage = quotaStorage(4000);
const A = await import("../public/src/shared/adminAccounts.js");

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwtFor = (email) => `${b64({ alg: "HS256" })}.${b64({ role: "admin", email })}.sig`;
const sess = (email) => ({ access_token: "at", refresh_token: "rt", user: { email } });

test("when storage is full the avatar is dropped, the rest is kept, and it is logged (not silent)", () => {
  A.upsertAccount(sess("a@x.com"), jwtFor("a@x.com"));
  A.upsertAccount(sess("b@x.com"), jwtFor("b@x.com"));
  A.activateAccount("a@x.com");
  localStorage.setItem("username", "Alice");
  localStorage.setItem("quiz_user_avatar", "x".repeat(2500)); // fits live, not next to its own snapshot

  const warnings = [];
  const realWarn = console.warn;
  console.warn = (...a) => warnings.push(a.join(" "));
  try {
    A.activateAccount("b@x.com"); // saves A's state: the full copy does not fit, the slim one does
  } finally {
    console.warn = realWarn;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /quiz_user_avatar/);
  assert.match(warnings[0], /a@x\.com/);

  A.activateAccount("a@x.com");
  assert.equal(localStorage.getItem("username"), "Alice", "light values survive the trim");
  assert.equal(localStorage.getItem("quiz_user_avatar"), null, "the heavy image is the one that is lost");
});
