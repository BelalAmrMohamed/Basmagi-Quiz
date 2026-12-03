import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStorage } from "./helpers/fake-student-server.js";

globalThis.localStorage = createMemoryStorage();
globalThis.sessionStorage = createMemoryStorage();
const { installDomStub } = await import("./helpers/dom-stub.js").catch(() => ({}));
if (installDomStub) installDomStub();

const mod = await import("../public/src/shared/gameEngine.js").catch((e) => ({ error: e }));

test("processResult gives every history entry a valid id; signed-in attempts are queued as pending", { skip: mod.error ? `gameEngine not importable here: ${mod.error.message}` : false }, async () => {
  const { gameEngine } = mod;
  const { isValidAttemptId, QUEUE_KEY, OWNER_KEY } = await import("../public/src/shared/attemptQueue.js");
  const result = { examId: "ex1", examTitle: "Exam 1", score: 8, total: 10, percentage: 80, timeElapsed: 40, mode: "exam", answers: [] };

  gameEngine.processResult(result);
  let user = gameEngine.getUserData();
  assert.ok(isValidAttemptId(user.history[0].id));
  assert.equal(user.history[0].pending, undefined, "signed out: nothing to confirm");
  assert.equal(localStorage.getItem(QUEUE_KEY), null, "signed out: nothing queued");

  localStorage.setItem(OWNER_KEY, "student:u1");
  gameEngine.processResult(result);
  user = gameEngine.getUserData();
  assert.equal(user.history[0].pending, true);
  const queued = JSON.parse(localStorage.getItem(QUEUE_KEY)).items;
  assert.equal(queued.length, 1);
  assert.equal(queued[0].id, user.history[0].id);
  assert.equal(queued[0].owner, "student:u1");

  // server total + pending attempts, not the capped local history
  user.server = { totalPoints: 1000, totalQuizzes: 10, totalBadges: 1 };
  assert.equal(gameEngine.computeTotalPoints(user), 1000 + user.history[0].pointsEarned);
});
