import test from "node:test";
import assert from "node:assert/strict";
import { blendPose, brainPose, calmAmount, calmRate, CALM_AFTER, ROUTINES } from "../public/src/features/home/brain-moves.js";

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

test("a long wait calms down gradually, with longer rests than moves", () => {
  assert.equal(calmAmount(CALM_AFTER), 0);
  assert.ok(calmAmount(CALM_AFTER + 2) > 0 && calmAmount(CALM_AFTER + 2) < 1);
  assert.equal(calmAmount(CALM_AFTER + 60), 1);
  assert.equal(calmRate(0, "rest"), 1);
  assert.ok(calmRate(1, "rest") < calmRate(1, "spin"));
  assert.ok(calmRate(1, "spin") < 1);
});

test("changing activity starts from the pose on screen and turns the short way", () => {
  const from = { rx: -TURN + 0.1, ry: 1, rz: 0, y: 10, squash: 0 };
  const to = { move: "rest", rx: 0, ry: 0, rz: 0, y: 0, squash: 0 };
  const start = blendPose(from, to, 0);
  assert.ok(offTurn(start.rx - from.rx) < 1e-9);
  assert.ok(Math.abs(start.rx) < 0.2);
  assert.equal(start.y, 10);
  assert.deepEqual(blendPose(from, to, 1), to);
});

test("the finish flip plays once and the error droop holds", () => {
  assert.equal(brainPose("done", 0.4).move, "flip");
  assert.equal(brainPose("done", 2).move, "rest");
  assert.ok(offTurn(brainPose("done", 2).rx) < 0.01);
  assert.ok(brainPose("error", 0.9).rx > 0.3 && brainPose("error", 0.9).y < 0);
});
