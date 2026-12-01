import test from "node:test";
import assert from "node:assert/strict";
import { setSelectHandler, canSelectInView, requestSelect, selectActions } from "../public/src/features/home/admin-select-bridge.js";

test("«تحديد» is offered only while the view's handler is alive", () => {
  assert.deepEqual(selectActions({ id: 1 }), []);
  let alive = true;
  const got = [];
  setSelectHandler((i) => got.push(i), () => alive);
  assert.equal(canSelectInView(), true);
  const [a] = selectActions({ id: 7 });
  assert.equal(a.label, "تحديد");
  a.onClick();
  assert.deepEqual(got, [{ id: 7 }]);
  alive = false;
  assert.equal(canSelectInView(), false);
  requestSelect({ id: 8 });
  assert.equal(got.length, 1);
});
