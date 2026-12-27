import test from "node:test";
import assert from "node:assert/strict";
import { cleanCountdown, countdownText, DEFAULT_COUNTDOWN } from "../public/src/shared/exam-countdown.js";
import { handleSiteSettingsAction } from "../api/_siteSettings.js";

const fakeRes = () => {
  const res = { statusCode: 0, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
};

test("countdown: validation and wording", () => {
  assert.deepEqual(cleanCountdown(DEFAULT_COUNTDOWN), DEFAULT_COUNTDOWN);
  assert.equal(cleanCountdown({ show: true, date: "2027-02-30" }), null);
  assert.equal(cleanCountdown({ show: "yes", date: "2027-02-01" }), null);
  const now = new Date(2026, 11, 27, 12);
  assert.equal(countdownText(DEFAULT_COUNTDOWN, now), "فاضل 3 أيام على الفاينال");
  assert.equal(countdownText({ show: false, date: "2026-12-30" }, now), "");
  assert.equal(countdownText({ show: true, date: "2026-12-01" }, now), "");
});

test("site settings are developer-only and reject bad dates", async () => {
  const res = fakeRes();
  await handleSiteSettingsAction({ body: {} }, res, "site-settings-save", "a", {}, { isOwner: false });
  assert.equal(res.statusCode, 403);
  const bad = fakeRes();
  await handleSiteSettingsAction({ body: { countdown: { show: true, date: "soon" } } }, bad, "site-settings-save", "a", {}, { isOwner: true });
  assert.equal(bad.statusCode, 400);
});

test("events are summed across days", async () => {
  const rows = [{ name: "draft_open", count: 2 }, { name: "mcp_copy", count: 1 }, { name: "draft_open", count: 3 }];
  const db = { from: () => ({ select: () => ({ gte: () => ({ limit: async () => ({ data: rows, error: null }) }) }) }) };
  const res = fakeRes();
  await handleSiteSettingsAction({ body: {} }, res, "site-events-list", "a", db, { isOwner: true });
  assert.deepEqual(res.body.events, [{ name: "draft_open", count: 5 }, { name: "mcp_copy", count: 1 }]);
});
