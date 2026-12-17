import test from "node:test";
import assert from "node:assert/strict";
import { NotifyClient } from "../public/app.js";

const current = { start: "22:00", end: "07:00" };
const proposed = { start: "20:00", end: "06:00" };
const response = {
  view: "quiet_impact", from: "2030-06-01T00:00:00.123Z", to: "2030-07-01T00:00:00.123Z",
  timezone: "Asia/Seoul", current, proposed, total: 12, current_matches: 4, proposed_matches: 7, added: 5, removed: 2,
};
function client(fetchImpl) {
  return new NotifyClient({ authClient: { getAccessToken: () => "access" }, basePath: "/notify", fetchImpl });
}

test("quiet impact sends only proposed hours with authorization, including explicit removal", async () => {
  for (const quiet_hours of [proposed, null]) {
    const result = quiet_hours ? response : { ...response, proposed: null, proposed_matches: 0, added: 0, removed: 4 };
    const calls = [];
    const notify = client(async (url, options) => {
      calls.push(url);
      assert.equal(options.headers.Authorization, "Bearer access");
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), { quiet_hours });
      return Response.json(result);
    });
    assert.deepEqual(await notify.previewPreferences({ quiet_hours, timezone: "UTC" }), result);
    assert.deepEqual(calls, ["/notify/preferences/notifications/preview"]);
  }
});

test("quiet impact accepts zero reservations and equal hours across the two settings", async () => {
  const empty = { ...response, current: null, proposed: null, total: 0, current_matches: 0, proposed_matches: 0, added: 0, removed: 0 };
  const unchanged = { ...response, proposed: current, proposed_matches: 4, added: 0, removed: 0 };
  for (const value of [empty, unchanged]) {
    const notify = client(async () => Response.json(value));
    assert.deepEqual(await notify.previewPreferences({ quiet_hours: value.proposed }), value);
  }
});

test("quiet impact rejects invalid intervals without sending a request", async () => {
  const notify = client(async () => assert.fail("invalid hours reached notify"));
  for (const quiet_hours of [undefined, [], {}, { start: "20:00" }, { start: "09:00", end: "09:00" },
    { start: "24:00", end: "07:00" }, { ...current, timezone: "UTC" }]) {
    await assert.rejects(notify.previewPreferences({ quiet_hours }), /시작과 종료/);
  }
});

test("quiet impact rejects stale windows, mismatched proposals and impossible count partitions", async () => {
  for (const changed of [
    { view: "upcoming" }, { to: "2030-07-01T00:00:00.124Z" }, { from: "bad" }, { timezone: "Not/AZone" },
    { proposed: current }, { proposed: null }, { current: null }, { current: { ...current, start: "25:00" } },
    { current: proposed, proposed_matches: 4, added: 2, removed: 2 },
    { total: "12" }, { total: 8 }, { total: Number.MAX_SAFE_INTEGER + 1 }, { current_matches: -1 },
    { proposed_matches: 7.5 }, { added: 4 }, { removed: 3 }, { added: 8, removed: 5 },
  ]) {
    const notify = client(async () => Response.json({ ...response, ...changed }));
    await assert.rejects(notify.previewPreferences({ quiet_hours: proposed }), { cause: "invalid_impact" });
  }
});
