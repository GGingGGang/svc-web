import test from "node:test";
import assert from "node:assert/strict";
import { ScheduleClient } from "../public/app.js";
import { checkedWeek } from "../public/week-review.js";

const timezone = "America/New_York";
const from = "2030-11-01";
const first = { id: "0b322721-fb4b-437f-8071-a8fbc16cf90a", title: "회의", start_at: "2030-11-03T04:00:00Z", end_at: null };
const second = { id: "b612c0ba-58b0-461c-a706-b3cd1c600e10", title: "근무", start_at: "2030-11-03T04:00:00Z", end_at: "2030-11-04T05:00:00Z" };

function payload() {
  return {
    from_date: from, timezone,
    days: Array.from({ length: 7 }, (_, index) => ({
      date: "2030-11-0" + (index + 1), has_more_conflicts: false, tentative_count: 1,
      confirmed_count: index === 2 ? 3 : 1, all_day_count: 1,
      busy_minutes: index === 2 ? 1500 : 0, overlap_minutes: index === 2 ? 30 : 0,
      conflicts: index === 2 ? [first, second] : [],
    })),
  };
}

test("week review makes an independent authenticated, abortable request", async () => {
  const { signal } = new AbortController();
  const schedules = new ScheduleClient({
    authClient: { getAccessToken: () => "access" },
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).pathname, "/v1/core/schedules/week-review");
      assert.deepEqual(Object.fromEntries(new URL(url).searchParams), { from_date: from, timezone });
      assert.equal(options.signal, signal);
      assert.equal(options.headers.Authorization, "Bearer access");
      return Response.json(payload());
    },
  });
  assert.deepEqual(checkedWeek(await schedules.weekReview(from, timezone, signal), from, timezone), payload().days);
});

test("week review accepts 25-hour local dates, but rejects mixed windows and incomplete summaries", () => {
  const original = payload();
  assert.equal(checkedWeek(original, from, timezone)[2].busy_minutes, 1500);
  for (const invalid of [
    null, {}, { ...original, timezone: "UTC" }, { ...original, from_date: "2030-11-02" },
    { ...original, days: original.days.slice(1) },
    ...[
      { date: "2030-11-01" }, { overlap_minutes: 1501 }, { busy_minutes: "30" },
      { all_day_count: 4 }, { tentative_count: -1 }, { has_more_conflicts: true },
      { conflicts: [first, first] }, { conflicts: [first, { ...second, id: "bad" }] },
      { conflicts: [first, { ...second, end_at: undefined }] }, { conflicts: null },
    ].map((change) => {
      const value = payload();
      Object.assign(value.days[2], change);
      return value;
    }),
  ]) assert.throws(() => checkedWeek(invalid, from, timezone), { cause: "invalid_week" });
});
