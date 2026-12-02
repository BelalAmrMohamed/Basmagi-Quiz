import test from "node:test";
import assert from "node:assert/strict";

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
globalThis.localStorage = mem();
globalThis.sessionStorage = mem();

const A = await import("../public/src/shared/adminAccounts.js");
const { UserProfileManager } = await import("../public/src/shared/userProfile.js");
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwtFor = (email) => `${b64({ alg: "HS256" })}.${b64({ role: "admin", email })}.sig`;
const sess = (email) => ({ access_token: "at-" + email, refresh_token: "rt-" + email, user: { email } });

test("userProfile.saveProfile never rolls back game data written after it loaded", () => {
  localStorage.setItem("quiz_user_profile", JSON.stringify({ totalPoints: 10, history: [{ pointsEarned: 10 }] }));
  const mgr = new UserProfileManager();
  // gameEngine writes more progress after the singleton loaded
  localStorage.setItem("quiz_user_profile", JSON.stringify({ totalPoints: 50, history: [{ pointsEarned: 10 }, { pointsEarned: 40 }] }));
  mgr.setBio("hello");
  const stored = JSON.parse(localStorage.getItem("quiz_user_profile"));
  assert.equal(stored.totalPoints, 50);
  assert.equal(stored.history.length, 2);
  assert.equal(stored.bio, "hello");
  mgr.reset();
  assert.equal(JSON.parse(localStorage.getItem("quiz_user_profile")).history.length, 2, "reset keeps progress");
});

test("sign-out hands the live keys back to the visitor and sign-in restores the account", () => {
  localStorage.removeItem("username");
  localStorage.setItem("username", "Visitor");
  A.upsertAccount(sess("a@x.com"), jwtFor("a@x.com"));
  A.activateAccount("a@x.com"); // first account adopts "Visitor"
  localStorage.setItem("username", "Alice");
  A.releaseLiveState("a@x.com"); // explicit sign-out
  A.removeAccount("a@x.com");
  assert.equal(localStorage.getItem("username"), null, "admin's name is not left for the next visitor");
  localStorage.setItem("username", "Guest");
  A.upsertAccount(sess("a@x.com"), jwtFor("a@x.com"));
  A.activateAccount("a@x.com");
  assert.equal(localStorage.getItem("username"), "Alice", "own state restored");
  A.releaseLiveState("a@x.com");
  A.removeAccount("a@x.com");
  assert.equal(localStorage.getItem("username"), "Guest", "visitor state restored");
});

test("a different new account does not inherit the visitor's data after a sign-out", () => {
  localStorage.setItem("username", "Guest2");
  A.upsertAccount(sess("z@x.com"), jwtFor("z@x.com"));
  A.activateAccount("z@x.com");
  assert.equal(localStorage.getItem("username"), null);
});

test("removeAccount (error/renewal paths) never wipes the live local state", () => {
  localStorage.setItem("username", "Keep");
  A.upsertAccount(sess("k@x.com"), jwtFor("k@x.com"));
  A.activateAccount("k@x.com");
  localStorage.setItem("username", "KeepMe");
  A.removeAccount("k@x.com");
  assert.equal(localStorage.getItem("username"), "KeepMe");
});

test("a wiped live state is restored from the account's snapshot on activation", () => {
  A.upsertAccount(sess("h@x.com"), jwtFor("h@x.com"));
  A.activateAccount("h@x.com");
  localStorage.setItem("username", "Healer");
  A.upsertAccount(sess("m@x.com"), jwtFor("m@x.com"));
  A.activateAccount("m@x.com"); // snapshots h, m starts clean
  A.activateAccount("h@x.com"); // back to h
  assert.equal(localStorage.getItem("username"), "Healer");
  localStorage.removeItem("username"); // simulate the wipe
  A.activateAccount("h@x.com");
  assert.equal(localStorage.getItem("username"), "Healer", "self-healed from snapshot");
});

test("a freshly activated account shows its cached switcher name instead of the default", () => {
  A.upsertAccount(sess("n@x.com"), jwtFor("n@x.com"));
  A.setAccountProfile("n@x.com", { displayName: "حموكشة", avatarUrl: null });
  A.activateAccount("n@x.com");
  assert.equal(localStorage.getItem("username"), "حموكشة");
});
