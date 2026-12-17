import test from "node:test";
import assert from "node:assert/strict";
import { ScheduleClient } from "../public/app.js";
import { movingSchedule, moveOptions } from "../public/reschedule.js";

const item = {
  id: "d68faa1b-0179-4674-ba25-10b2807f1c55", revision: 17, status: "confirmed", timezone: "America/New_York",
  start_at: "2030-11-03T05:30:00Z", end_at: "2030-11-03T06:30:00Z",
};
const query = { ...movingSchedule(item), date: "2030-11-03", start_time: "00:00", end_time: "06:00" };

test("moving schedule preserves actual duration through DST and handles missing ends and legacy zones", () => {
  assert.deepEqual(movingSchedule(item), {
    moving_id: item.id, moving_revision: 17, timezone: "America/New_York", duration_minutes: 60,
  });
  assert.deepEqual(movingSchedule({ ...item, timezone: "", end_at: null }), {
    moving_id: item.id, moving_revision: 17, timezone: "UTC", duration_minutes: 30,
  });
  for (const changes of [
    { status: "tentative" }, { status: "cancelled" }, { all_day: true }, { revision: null },
    { timezone: "no/such" }, { start_at: "unknown" }, { end_at: item.start_at },
    { end_at: "2030-11-03T06:30:30Z" }, { end_at: "2030-11-03T17:31:00Z" },
  ]) assert.equal(movingSchedule({ ...item, ...changes }), null);
});

test("move suggestions require a scoped ID and revision and reject unverified folds and the original time", () => {
  const first = { start_at: item.start_at, end_at: item.end_at, start_fold: "earlier", end_fold: "later", available_until: "2030-11-03T06:40:00Z" };
  const second = { start_at: "2030-11-03T07:00:00Z", end_at: "2030-11-03T08:00:00Z", available_until: "2030-11-03T08:00:00Z" };
  const read = (changes) => moveOptions({ ...query, slots: [first, second], ...changes }, query, item.start_at);
  assert.deepEqual(read({}), [second]);
  for (const changes of [{ moving_revision: 18 }, { moving_id: undefined }, { moving_revision: undefined },
    { slots: [{ ...first, end_fold: undefined }] }, { slots: [], moving_id: "other" }]) {
    assert.throws(() => read(changes), { cause: "invalid_slots" });
  }
});

test("reschedule sends a versioned availability filter then only UTC start, precondition and idempotency key", async () => {
  const calls = [];
  const schedules = new ScheduleClient({
    authClient: { getAccessToken: () => "session" },
    fetchImpl: async (url, options) => {
      calls.push({ url: new URL(url), ...options });
      return Response.json({});
    },
  });
  const start = "2030-11-03T07:00:00Z";
  await schedules.availability(query);
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { ...query, moving_revision: "17", duration_minutes: "60" });
  await schedules.reschedule(item.id, start, 17, "key");
  assert.equal(calls[1].url.pathname, "/v1/core/schedules/" + item.id + "/reschedule");
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].headers["If-Match"], '"17"');
  assert.equal(calls[1].headers["Idempotency-Key"], "key");
  assert.equal(calls[1].headers.Authorization, "Bearer session");
  assert.deepEqual(JSON.parse(calls[1].body), { start_at: start });
  assert.throws(() => schedules.reschedule(item.id, start, null, "key"));
  assert.throws(() => schedules.reschedule(item.id, start, 17, ""));
  assert.throws(() => schedules.availability({ ...query, moving_revision: undefined }));
  assert.equal(calls.length, 2);
  for (const gap of [-1, 2.5, 121, "30", null]) {
    assert.throws(() => schedules.availability({ ...query, buffer_minutes: gap }));
    assert.throws(() => schedules.reschedule(item.id, start, 17, "key", gap));
  }
  await schedules.availability({ ...query, buffer_minutes: 120 });
  assert.equal(calls[2].url.searchParams.get("buffer_minutes"), "120");
  await schedules.reschedule(item.id, start, 17, "other-key", 120);
  assert.deepEqual(JSON.parse(calls[3].body), { start_at: start, buffer_minutes: 120 });
});
