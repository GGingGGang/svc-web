import { test } from "node:test";
import assert from "node:assert/strict";
import { readPreview, selection } from "../public/import-preview.js";

const event = {
  item_id: "0de5c9fb-9213-4121-8864-a36daaf673bc",
  title: "일정", status: "confirmed", start_at: "2030-01-01T23:00:00Z", end_at: null, timezone: "Asia/Seoul",
  all_day: false, issues: null, possible_duplicates: false,
};
const data = {
  preview_id: "bf64b72b-0994-46d7-b0ec-43f9f4ab38a2",
  expires_at: "2030-01-01T23:00:00.123456Z", duplicate_file: true, events: [event],
};
const read = patch => readPreview({ ...data, events: [{ ...event, ...patch }] });

test("file history does not affect selection and duplicate indicators never become blocking issues", () => {
  for (const possible_duplicates of [false, [], true, ["existing-id"]]) {
    const preview = read({ possible_duplicates });
    const warn = possible_duplicates === true || possible_duplicates.length > 0;
    assert.equal(preview.rows[0].duplicate, warn);
    assert.deepEqual(selection(preview), warn ? [] : [event.item_id]);
    preview.rows[0].checked = true;
    assert.deepEqual(selection(preview), [event.item_id]);
  }
});

test("issues block even forced selections without exposing raw issue details", () => {
  for (const issue of ["missing_or_duplicate_summary", "unsupported_property:rrule", "unknown_property", "future_code"]) {
    const preview = read({ issues: [issue], possible_duplicates: true });
    const [row] = preview.rows;
    assert.equal(row.checked, false);
    assert.ok(row.problem && !row.problem.includes(issue));
    row.checked = true;
    assert.deepEqual(selection(preview), []);
  }
});

test("inclusive all-day labels survive leap days independent of UTC and device time", () => {
  const day = { all_day: true, start_date: "2028-02-29", end_date: "2028-03-01" };
  assert.equal(read(day).rows[0].timing, "종일 · 2028-02-29");
  assert.equal(read({ ...day, end_date: "2028-03-02" }).rows[0].timing, "종일 · 2028-02-29 ~ 2028-03-01");
  assert.deepEqual(selection(read({ ...day, end_date: day.start_date })), []);
  assert.match(read({}).rows[0].timing, /Asia\/Seoul/);
});

test("unsafe payloads, duplicate UUIDs and missing flags cannot enable confirmation", () => {
  for (const patch of [{ events: [event, { ...event, item_id: event.item_id.toUpperCase() }] },
    { events: Array(101).fill(event) }, { preview_id: "" }, { duplicate_file: 1 }, { expires_at: "2030-02-30T10:00:00Z" }]) {
    assert.throws(() => readPreview({ ...data, ...patch }));
  }
  for (const patch of [{ issues: undefined }, { issues: [null] }, { possible_duplicates: "true" }, { item_id: "a" }]) {
    assert.throws(() => read(patch));
  }
  for (const patch of [{ timezone: "Bogus/Zone" }, { status: "bogus" }, { start_at: null }, { all_day: undefined }]) {
    assert.deepEqual(selection(read(patch)), []);
  }
  assert.deepEqual(selection(readPreview({ ...data, events: [] })), []);
});
