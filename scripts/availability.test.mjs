import assert from "node:assert/strict";
import test from "node:test";
import { ScheduleClient } from "../public/app.js";
import { checkedSlots, checkedWeekSlots, initialWindow, orderedFoldTimes, validHours } from "../public/availability.js";

const query = {
  date: "2030-06-04", timezone: "Asia/Seoul", start_time: "09:00", end_time: "18:00", duration_minutes: 45,
};
const slot = { start_at: "2030-06-04T00:15:00Z", end_at: "2030-06-04T01:00:00Z", available_until: "2030-06-04T01:45:00.125Z" };

test("availability sends only the five search fields with user authorization and the cancellation signal", async () => {
  const { signal } = new AbortController();
  const client = new ScheduleClient({
    authClient: { getAccessToken: () => "test" },
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).pathname, "/v1/core/schedules/availability");
      assert.deepEqual(Object.fromEntries(new URL(url).searchParams), { ...query, duration_minutes: "45" });
      assert.equal(options.headers.Authorization, "Bearer test");
      assert.equal(options.signal, signal);
      return Response.json({ code: "ambiguous_local_time", error: "ambiguous local time" }, { status: 422 });
    },
  });
  await assert.rejects(client.availability({ ...query, debug: true }, signal), { code: "ambiguous_local_time", status: 422 });
});

test("availability defaults use the display date and round forward or advance to tomorrow", () => {
  const at = (instant) => initialWindow("Asia/Seoul", Date.parse(instant));
  assert.equal(at("2030-06-04T02:13:00Z").start_time, "11:15");
  assert.deepEqual(at("2030-06-04T08:10:00Z"), { ...query, date: "2030-06-05", duration_minutes: 60 });
  assert.deepEqual(at("2030-06-03T16:00:00Z"), { ...query, duration_minutes: 60 });
});

test("suggest a preferred weekday across year-end, time zones and DST, retaining explicit hours", () => {
  const hours = { start_time: "08:05", end_time: "17:00", duration_minutes: 30 };
  const at = (timezone, instant, weekdays) => initialWindow(timezone, Date.parse(instant), { ...hours, weekdays });
  const weekdays = [1, 2, 3, 4, 5];
  assert.deepEqual(at("Asia/Seoul", "2027-12-31T08:30:00Z", weekdays),
    { ...hours, date: "2028-01-03", timezone: "Asia/Seoul" });
  assert.equal(at("America/New_York", "2027-03-12T22:30:00Z", weekdays).date, "2027-03-15");
  assert.equal(at("UTC", "2027-12-26T17:00:00Z", [7]).date, "2028-01-02");
  assert.equal(at("UTC", "2027-12-26T11:20:00Z", [6, 7]).start_time, "11:30");
  for (const invalid of [[], [8], [1, 1], ["1"], false]) {
    assert.equal(at("UTC", "2027-12-26T11:20:00Z", invalid).date, "2027-12-26");
  }
});

test("personal hours preserve a precise start, adjust for today, and reject a malformed profile", () => {
  const hours = { start_time: "08:05", end_time: "12:00", duration_minutes: 30 };
  const at = (time, value = hours) => initialWindow("UTC", Date.parse("2030-12-31T" + time + ":00Z"), value);
  assert.ok(validHours(hours));
  assert.equal(at("04:20").start_time, "08:05");
  assert.equal(at("11:29").start_time, "11:30");
  assert.deepEqual(at("11:31"), { ...hours, timezone: "UTC", date: "2031-01-01" });
  for (const bad of [
    { duration_minutes: 0 }, { duration_minutes: "30" }, { duration_minutes: 236 },
    { buffer_minutes: -1 }, { buffer_minutes: 121 }, { buffer_minutes: "15" }, { buffer_minutes: null },
    { start_time: "8:05" }, { start_time: "12:00" }, { end_time: "23:60" }, { start_time: null },
  ]) {
    assert.equal(validHours({ ...hours, ...bad }), false);
    assert.equal(at("00:00", { ...hours, ...bad }).start_time, "09:00");
  }
});

test("availability validates echoed conditions, chronology, local precision and non-overlapping intervals", () => {
  const payload = { ...query, slots: [slot] };
  assert.deepEqual(checkedSlots(payload, query), [{
    draft: { timezone: query.timezone, start_at: "2030-06-04T09:15", end_at: "2030-06-04T10:00" },
    until: "10:45", remaining: 45,
  }]);
  for (const invalid of [
    null, {}, { ...payload, timezone: "UTC" }, { ...payload, date: "2030-06-05" }, { ...payload, duration_minutes: 60 },
    { ...payload, slots: [slot, slot] }, ...[
      { end_at: slot.start_at }, { start_fold: "earlier" }, { available_until: slot.start_at },
      { start_at: "2030-06-04T00:15:10Z", end_at: "2030-06-04T01:00:10Z" },
      { available_until: "2030-06-04T09:01:00Z" }, { available_until: undefined },
    ].map((change) => ({ ...payload, slots: [{ ...slot, ...change }] })),
  ]) assert.throws(() => checkedSlots(invalid, query), { cause: "invalid_slots" });
});

test("availability rejects missing or swapped folds and respects real elapsed time through DST", () => {
  const winter = { ...query, timezone: "America/New_York", date: "2030-11-03", start_time: "00:00", end_time: "04:00" };
  const fallback = {
    start_at: "2030-11-03T05:30:00Z", start_fold: "earlier", end_at: "2030-11-03T06:15:00Z", end_fold: "later",
    available_until: "2030-11-03T07:00:00Z",
  };
  const read = (changes) => checkedSlots({ ...winter, slots: [{ ...fallback, ...changes }] }, winter);
  assert.ok(orderedFoldTimes(read({})[0].draft));
  for (const changes of [{ start_fold: undefined }, { start_fold: "later" }, { end_fold: "earlier" }, { end_fold: null }]) {
    assert.throws(() => read(changes), { cause: "invalid_slots" });
  }
  const spring = { ...winter, date: "2030-03-10" };
  const slots = [{ start_at: "2030-03-10T06:30:00Z", end_at: "2030-03-10T07:15:00Z", available_until: "2030-03-10T08:00:00Z" }];
  assert.deepEqual(checkedSlots({ ...spring, slots }, spring)[0].draft, {
    timezone: spring.timezone, start_at: "2030-03-10T01:30", end_at: "2030-03-10T03:15",
  });
});

test("weekly availability sends ordered ISO weekdays and never combines the move filter", async () => {
  const calls = [];
  const schedules = new ScheduleClient({
    authClient: { getAccessToken: () => "session" },
    fetchImpl: async (url, options) => {
      calls.push(new URL(url));
      assert.equal(options.headers.Authorization, "Bearer session");
      return Response.json({});
    },
  });
  await schedules.availability({ ...query, weekdays: [1, 6, 7], buffer_minutes: 15 });
  assert.equal(calls[0].pathname, "/v1/core/schedules/availability/week");
  assert.deepEqual(Object.fromEntries(calls[0].searchParams), { ...query, weekdays: "1,6,7", duration_minutes: "45", buffer_minutes: "15" });
  for (const weekdays of [null, [], [0], [8], [2, 1], [1, 1], ["1"], "1,2"]) {
    assert.throws(() => schedules.availability({ ...query, weekdays }));
  }
  assert.throws(() => schedules.availability({ ...query, weekdays: [1], moving_id: "a", moving_revision: 2 }));
  assert.equal(calls.length, 1);
});

test("weekly availability orders selected dates across year-end in the search timezone", () => {
  const filters = { ...query, date: "2027-12-31", timezone: "Pacific/Auckland", weekdays: [1, 5, 7], buffer_minutes: 15 };
  const days = [
    { date: "2027-12-31", slots: [] },
    { date: "2028-01-02", slots: [] },
    { date: "2028-01-03", slots: [{
      start_at: "2028-01-02T20:00:00Z", end_at: "2028-01-02T20:45:00Z", available_until: "2028-01-02T21:00:00Z",
    }] },
  ];
  const verify = (overrides) => checkedWeekSlots({ ...filters, days, ...overrides }, filters);
  const week = verify({});
  assert.deepEqual(week.map((day) => day.date), days.map((day) => day.date));
  assert.deepEqual(week[2].slots[0].draft, { timezone: "Pacific/Auckland", start_at: "2028-01-03T09:00", end_at: "2028-01-03T09:45" });
  for (const change of [
    { slots: [] }, { moving_id: "other" }, { buffer_minutes: undefined }, { buffer_minutes: 5 }, { timezone: "UTC" },
    { duration_minutes: 30 }, { weekdays: [1, 5] }, { weekdays: [5, 7, 1] }, { weekdays: [1, 5, 5] },
    { days: undefined }, { days: days.slice(1) }, { days: [...days].reverse() }, { days: [...days, days[2]] },
    { days: [days[0], days[0], days[2]] }, { days: [days[0], days[1], { ...days[2], error: "nonexistent_local_time" }] },
    { days: [{ ...days[0], error: "no_schedule" }, ...days.slice(1)] },
    { days: [{ ...days[0], slots: days[2].slots }, ...days.slice(1)] },
  ]) assert.throws(() => verify(change), { cause: "invalid_slots" });
});

test("weekly availability keeps valid dates beside DST errors and checks ambiguous slots", () => {
  const filters = { ...query, date: "2030-11-02", timezone: "America/New_York", weekdays: [6, 7], start_time: "01:15", end_time: "03:00" };
  const days = [{ date: "2030-11-02", slots: [] }, { date: "2030-11-03", slots: [], error: "ambiguous_local_time" }];
  assert.deepEqual(checkedWeekSlots({ ...filters, days }, filters), days);
  days[1] = { date: "2030-11-03", slots: [{
    start_at: "2030-11-03T05:30:00Z", end_at: "2030-11-03T06:15:00Z", available_until: "2030-11-03T07:00:00Z",
    start_fold: "earlier", end_fold: "later",
  }] };
  filters.start_time = "00:30";
  const slot = checkedWeekSlots({ ...filters, days }, filters)[1].slots[0];
  assert.equal(slot.draft.start_fold, "earlier");
  assert.equal(slot.draft.end_fold, "later");
  delete days[1].slots[0].start_fold;
  assert.throws(() => checkedWeekSlots({ ...filters, days }, filters), { cause: "invalid_slots" });
});
