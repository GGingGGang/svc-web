import test from "node:test";
import assert from "node:assert/strict";
import { NotifyClient } from "../public/app.js";

const id = n => "11111111-1111-4111-8111-" + String(n).padStart(12, "0");
const from = "2030-05-02T00:00:00.000Z";
const to = "2030-06-01T00:00:00.000Z";
const timezone = "Asia/Seoul";
const cursor = "opaque_cursor_123456";
const row = { id: id(88), dispatch_id: id(4), channel: "telegram", status: "sent", reason_code: null,
  attempt_count: 1, is_test: false, schedule_id: id(6), scheduled_at: from, created_at: null };
const result = { view: "recent", from, to, timezone, has_more: false, next_cursor: null, notifications: [row] };
const position = { cursor, from, to, timezone, scheduled_at: from, dispatch_id: id(5) };
const auth = () => ({ getAccessToken: () => "fixture", sessionVersion: 0 });
const client = (fetchImpl, authClient = auth()) => new NotifyClient({ fetchImpl, authClient, basePath: "/notify" });
const response = body => client(async () => Response.json(body));

test("recent uses the original cursor and accepts tests and storage IDs independent from dispatch IDs", async () => {
  const calls = [];
  const page = { ...result, schedule_id: id(6) };
  const api = client(async (path, options) => {
    calls.push([path, options.method]);
    return Response.json(page);
  });
  assert.deepEqual(await api.recent(id(6), position), page);
  assert.deepEqual(calls, [["/notify/notifications?view=recent&days=30&limit=100&schedule_id=" + id(6) + "&cursor=" + cursor, "GET"]]);
  const testRow = { ...row, is_test: true, scheduled_at: null, created_at: from };
  delete testRow.schedule_id;
  assert.deepEqual((await response({ ...result, notifications: [testRow] }).recent()).notifications, [testRow]);
});

test("recent rejects malformed windows, scope changes and invalid cursor progression", async () => {
  for (const change of [
    { view: "upcoming" }, { from: "2030-05-03T00:00:00.000Z" }, { to: "invalid" },
    { timezone: "Bad/Time" }, { timezone: "Asia/Tokyo" }, { schedule_id: id(9) }, { has_more: 0 },
    { has_more: true }, { next_cursor: cursor }, { next_cursor: undefined }, { notifications: [row, row] },
    { notifications: [row, { ...row, dispatch_id: id(5) }] }, { notifications: null },
  ]) await assert.rejects(response({ ...result, ...change }).recent(undefined, position), /확인할 수 없습니다/);
  const notifications = Array.from({ length: 100 }, (_, i) => ({ ...row, id: id(500 - i), dispatch_id: id(300 - i) }));
  const page = { ...result, has_more: true, next_cursor: cursor, notifications };
  assert.deepEqual(await response(page).recent(), page);
  for (const next_cursor of ["", "x?", "a".repeat(513), cursor]) {
    await assert.rejects(response({ ...page, next_cursor }).recent(undefined, { ...position, dispatch_id: id(301) }));
  }
  await assert.rejects(response({ ...page, notifications: [...notifications, row] }).recent());
});

test("recent checks scope, time boundaries and typed fields before rendering rows", async () => {
  for (const invalid of [
    { channel: "<script>" }, { schedule_id: id(7) }, { schedule_id: undefined }, { is_test: true },
    { is_test: "false" }, { id: "__proto__" }, { status: "bad" }, { reason_code: "raw error" },
    { attempt_count: -1 }, { attempt_count: 1.5 }, { created_at: "" }, { scheduled_at: to },
    { scheduled_at: null }, { dispatch_id: id(5) }, { dispatch_id: id(8) },
  ]) {
    await assert.rejects(response({ ...result, schedule_id: id(6), notifications: [{ ...row, ...invalid }] })
      .recent(id(6), position), { cause: "invalid_history" });
  }
});

test("only the old notify version on the first page can fall back, never across a session change", async () => {
  const old = () => Response.json({ error: "invalid_upcoming_query" }, { status: 400 });
  const calls = [];
  const api = client(async path => {
    calls.push(path);
    return path.includes("view=recent") ? old() : Response.json({ notifications: [] });
  });
  assert.deepEqual((await api.recent()).notifications, []);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /[?]from=.+&to=/);
  await assert.rejects(api.recent(undefined, position), { status: 400 });
  assert.equal(calls.length, 3);
  for (const [status, error] of [[400, "invalid_cursor"], [503, "history_incomplete"], [403, "forbidden"]]) {
    let count = 0;
    const broken = client(async () => { count++; return Response.json({ error }, { status }); });
    await assert.rejects(broken.recent(), { status, code: error });
    assert.equal(count, 1);
  }
  for (const payload of [old, () => Response.json(result)]) {
    const session = auth();
    const switched = client(async () => { session.sessionVersion++; return payload(); }, session);
    await assert.rejects(switched.recent());
    assert.equal(session.sessionVersion, 1);
  }
});
