import test from "node:test";
import assert from "node:assert/strict";
import { brainPose, ROUTINES } from "../public/src/features/home/brain-moves.js";

const TURN = Math.PI * 2;
const offTurn = (a) => Math.abs(a - Math.round(a / TURN) * TURN);

test("each activity performs all of its moves and never drifts crooked", () => {
  for (const [activity, routine] of Object.entries(ROUTINES)) {
    const seen = new Set();
    for (let t = 0; t < 20; t += 0.02) {
      const pose = brainPose(activity, t);
      seen.add(pose.move);
      for (const key of ["rx", "ry", "rz", "y", "squash"]) assert.ok(Number.isFinite(pose[key]), key);
      if (pose.move === "rest") assert.ok(offTurn(pose.rx) < 0.01 && offTurn(pose.rz) < 0.1, `${activity} at ${t}`);
    }
    for (const [name] of routine.moves) assert.ok(seen.has(name), `${activity}: ${name}`);
  }
});

test("an unknown activity falls back to thinking", () => {
  assert.deepEqual(brainPose("nope", 1), brainPose("thinking", 1));
});
