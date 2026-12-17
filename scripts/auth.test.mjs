import test from "node:test";
import assert from "node:assert/strict";

import { AuthClient, NotifyClient, ScheduleClient, authUrl, errorMessage, readConfig } from "../public/app.js";

function storage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  };
}

function tokenResponse(access = "access-1", refresh = "refresh-1") {
  return new Response(JSON.stringify({ access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: 3600 }), { status: 200 });
}

test("parallel profile reads renew once, while a rejected password is never sent twice", async () => {
  let renewals = 0;
  let passwordAttempts = 0;
  const auth = new AuthClient({ storage: storage(), fetchImpl: async (url, opts) => {
    if (url.endsWith("/login")) return tokenResponse();
    if (url.endsWith("/refresh")) { renewals++; return tokenResponse("access-2", "refresh-2"); }
    if (url.endsWith("/password/change")) { passwordAttempts++; return Response.json({}, { status: 401 }); }
    if (opts.headers.Authorization === "Bearer access-1") return Response.json({}, { status: 401 });
    assert.equal(opts.headers.Authorization, "Bearer access-2");
    return Response.json({ ok: true });
  } });
  await auth.login({ email: "user@example.test", password: "test" });
  const results = await Promise.all([auth.getAccount(), auth.getPlanningDefaults(), auth.listSessions()]);
  assert.ok(results.every((value) => value.ok));
  assert.equal(renewals, 1);
  await assert.rejects(auth.changePassword({ current_password: "wrong", new_password: "test" }), { status: 401 });
  assert.equal(passwordAttempts, 1);
  assert.equal(renewals, 1);
});

test("auth client uses the configured API origin", () => {
  const config = readConfig({ authBasePath: "https://api.ggang.cloud/v1/auth/" });
  assert.equal(authUrl(config, "/login"), "https://api.ggang.cloud/v1/auth/login");
});

test("both clients preserve the browser fetch receiver", async (t) => {
  t.mock.method(globalThis, "fetch", async function (url) {
    assert.equal(this, globalThis);
    return url.endsWith("/login")
      ? tokenResponse()
      : new Response(JSON.stringify({ schedules: [] }), { status: 200 });
  });
  const auth = new AuthClient({ storage: storage() });
  await auth.login({ email: "user@example.com", password: "secret" });
  const schedules = new ScheduleClient({ authClient: auth });
  assert.deepEqual(await schedules.list(), []);
});

test("login saves the access and refresh pair in session storage", async () => {
  const calls = [];
  const client = new AuthClient({
    config: readConfig(),
    storage: storage(),
    fetchImpl: async (url, options) => { calls.push({ url, options }); return tokenResponse(); }
  });

  await client.login({ email: "user@example.com", password: "secret" });
  assert.equal(calls[0].url, "https://api.ggang.cloud/v1/auth/login");
  assert.deepEqual(JSON.parse(calls[0].options.body), { email: "user@example.com", password: "secret" });
  assert.equal(client.getAccessToken(), "access-1");
  assert.equal(client.hasSession(), true);
});

test("a login completing after credentials are cleared cannot reinstate a previous identity", async () => {
  let resolve;
  const client = new AuthClient({ storage: storage(), fetchImpl: () => new Promise(done => { resolve = done; }) });
  const pending = client.login({ email: "first@example.test", password: "secret" });
  client.clear();
  resolve(tokenResponse());
  await assert.rejects(pending, /로그인 상태가 변경/);
  assert.equal(client.hasSession(), false);
  assert.equal(client.getAccessToken(), null);
});

test("session management uses bearer authentication and encodes family IDs", async () => {
  const calls = [];
  const client = new AuthClient({ storage: storage(), fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/login")) return tokenResponse();
    return options.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ sessions: [] });
  } });
  await client.login({ email: "user@example.com", password: "secret" });
  await client.listSessions();
  await client.revokeOtherSessions();
  await client.deleteSession("family/id");
  assert.equal(calls[1].url, "https://api.ggang.cloud/v1/auth/sessions");
  assert.equal(calls[1].options.headers.Authorization, "Bearer access-1");
  assert.equal(calls[1].options.method, "GET");
  assert.equal(calls[2].url, "https://api.ggang.cloud/v1/auth/sessions/revoke-others");
  assert.equal(calls[2].options.method, "POST");
  assert.equal(calls[3].url, "https://api.ggang.cloud/v1/auth/sessions/family%2Fid");
  assert.equal(calls[3].options.method, "DELETE");
  await client.getDeletionStatus("opaque-receipt");
  assert.equal(calls[4].url, "https://api.ggang.cloud/v1/auth/account/deletion");
  assert.equal(calls[4].options.headers["X-Deletion-Receipt"], "opaque-receipt");
});

test("refresh rotates the stored pair and clears an invalid session", async () => {
  const session = storage();
  const client = new AuthClient({ config: readConfig(), storage: session, fetchImpl: async () => tokenResponse("access-2", "refresh-2") });
  await client.login({ email: "user@example.com", password: "secret" });
  await client.refresh();
  assert.equal(client.getAccessToken(), "access-2");

  client.fetchImpl = async () => new Response(JSON.stringify({ error: "invalid_refresh_token" }), { status: 401 });
  await assert.rejects(() => client.refresh(), /로그인 정보가 만료/);
  assert.equal(client.hasSession(), false);
});

test("session label and planning updates send only their own fields", async () => {
  const calls = [];
  const client = new AuthClient({ storage: storage(), fetchImpl: async (url, options) => {
    if (url.endsWith("/login")) return tokenResponse();
    assert.equal(options.headers.Authorization, "Bearer access-1");
    calls.push([options.method, new URL(url).pathname, options.body && JSON.parse(options.body)]);
    return Response.json({});
  } });
  await client.login({ email: "user@example.test", password: "secret" });
  await client.setSessionLabel("a/b", "태블릿");
  await client.setSessionLabel("a/b", null);
  await client.getPlanningDefaults();
  const hours = { start_time: "07:30", end_time: "12:20", duration_minutes: 25 };
  await client.savePlanningDefaults({ ...hours, date: "2030-05-31", timezone: "Europe/London", reset: true });
  await client.resetPlanningDefaults();
  assert.deepEqual(calls, [
    ["PATCH", "/v1/auth/sessions/a%2Fb", { label: "태블릿" }],
    ["PATCH", "/v1/auth/sessions/a%2Fb", { label: null }],
    ["GET", "/v1/auth/account/planning", undefined],
    ["PUT", "/v1/auth/account/planning", hours],
    ["PUT", "/v1/auth/account/planning", { reset: true }],
  ]);
});

test("lost refresh response clears the uncertain token instead of sending it again", async () => {
  let refreshCalls = 0;
  const client = new AuthClient({
    storage: storage(),
    fetchImpl: async (url) => {
      if (url.endsWith("/refresh")) {
        refreshCalls++;
        throw new TypeError("network lost");
      }
      return tokenResponse();
    },
  });
  await client.login({ email: "user@example.com", password: "secret" });
  await assert.rejects(() => client.refresh(), /다시 로그인하세요/);
  assert.equal(client.hasSession(), false);
  assert.equal(client.getAccessToken(), null);
  assert.equal(await client.refresh(), null);
  assert.equal(refreshCalls, 1);
});

test("logout revokes the stored refresh token and clears local session state", async () => {
  const calls = [];
  const client = new AuthClient({
    config: readConfig(),
    storage: storage(),
    fetchImpl: async (url, options) => { calls.push({ url, options }); return new Response(null, { status: 204 }); }
  });
  client.saveTokenPair({ access_token: "access", refresh_token: "refresh", expires_in: 3600 });
  await client.logout();
  assert.equal(calls[0].url, "https://api.ggang.cloud/v1/auth/logout");
  assert.deepEqual(JSON.parse(calls[0].options.body), { refresh_token: "refresh" });
  assert.equal(client.hasSession(), false);
});

test("auth errors stay user-facing without exposing response content", () => {
  assert.equal(errorMessage(401, { error: "invalid_credentials" }), "이메일 또는 비밀번호를 확인하세요.");
  assert.match(errorMessage(503, {}), /HTTP 503/);
});

test("auth requests have a deadline and hide transport details", async () => {
  const client = new AuthClient({ storage: storage(), fetchImpl: async (_url, options) => {
    assert.equal(options.signal.aborted, false);
    throw new Error("private upstream address");
  } });
  await assert.rejects(() => client.login({ email: "user@example.com", password: "secret" }), (error) => {
    assert.match(error.message, /연결을 확인하고 다시 시도하세요/);
    assert.doesNotMatch(error.message, /private upstream address/);
    return true;
  });
});

test("failed auth and schedule responses expose only valid correlation IDs", async () => {
  const auth = new AuthClient({ storage: storage(), fetchImpl: async () => new Response(JSON.stringify({ error: "invalid_credentials" }), { status: 401, headers: { "X-Error-ID": "0123456789abcdef0123456789abcdef" } }) });
  await assert.rejects(() => auth.login({ email: "user@example.com", password: "secret" }), /오류 ID: 0123456789abcdef0123456789abcdef/);
  const schedules = new ScheduleClient({ authClient: { getAccessToken: () => "access" }, fetchImpl: async () => new Response(JSON.stringify({ error: "internal" }), { status: 503, headers: { "X-Request-ID": "123e4567-e89b-12d3-a456-426614174000" } }) });
  await assert.rejects(() => schedules.list(), (error) => { assert.equal(error.requestId, "123e4567-e89b-12d3-a456-426614174000"); return true; });
  schedules.fetchImpl = async () => new Response("{}", { status: 503, headers: { "X-Request-ID": "contains-private-data" } });
  await assert.rejects(() => schedules.list(), (error) => { assert.equal(error.requestId, null); return true; });
});

test("schedule client follows the core schedule contract with bearer auth", async () => {
  const session = storage();
  const auth = new AuthClient({ storage: session, fetchImpl: async () => tokenResponse() });
  await auth.login({ email: "user@example.com", password: "secret" });
  const calls = [];
  const schedules = new ScheduleClient({ authClient: auth, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return Response.json(calls.length === 1
      ? { schedules: [{ id: "first" }], next_cursor: "page/2" }
      : { schedules: [{ id: "second" }], next_cursor: null });
  } });
  assert.deepEqual(await schedules.list({ status: "confirmed" }), [{ id: "first" }, { id: "second" }]);
  const first = new URL(calls[0].url);
  const second = new URL(calls[1].url);
  assert.equal(first.origin + first.pathname, "https://api.ggang.cloud/v1/core/schedules");
  const from = Date.parse(first.searchParams.get("from"));
  const to = Date.parse(first.searchParams.get("to"));
  assert.ok(from <= Date.now() && Date.now() < to && to - from <= 366 * 86400000);
  assert.equal(first.searchParams.get("status"), "confirmed");
  assert.equal(first.searchParams.get("limit"), "100");
  assert.equal(second.searchParams.get("cursor"), "page/2");
  second.searchParams.delete("cursor");
  assert.equal(second.href, first.href);
  assert.equal(calls[0].options.headers.Authorization, "Bearer access-1");
});

test("schedule pages send bounded filters and return the opaque next cursor", async () => {
  let request;
  const client = new ScheduleClient({ authClient: { getAccessToken: () => "access-page" }, fetchImpl: async (url, options) => {
    request = { url, options };
    return Response.json({ schedules: [{ id: "one" }], next_cursor: "cursor/next" });
  } });
  const result = await client.listPage({ from: "2030-01-01T00:00:00Z", to: "2030-02-01T00:00:00Z", status: "confirmed", q: "team", limit: 20 });
  assert.deepEqual(result, { schedules: [{ id: "one" }], nextCursor: "cursor/next" });
  const url = new URL(request.url);
  assert.equal(url.searchParams.get("limit"), "20");
  assert.equal(url.searchParams.get("q"), "team");
  assert.equal(url.searchParams.get("status"), "confirmed");
  assert.equal(request.options.headers.Authorization, "Bearer access-page");
  await client.listPage({ from: "2030-01-01T00:00:00Z", to: "2030-02-01T00:00:00Z", limit: 20, cursor: "cursor/next" });
  assert.equal(new URL(request.url).searchParams.get("cursor"), "cursor/next");
});

test("schedule delete waits for a 204 response and reports failure", async () => {
  const calls = [];
  const schedules = new ScheduleClient({
    authClient: { getAccessToken: () => "access-1" },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(null, { status: calls.length === 1 ? 503 : 204 });
    },
  });
  await assert.rejects(() => schedules.delete("schedule-1"), /HTTP 503/);
  assert.equal(await schedules.delete("schedule-1"), null);
  assert.equal(calls[0].url, "https://api.ggang.cloud/v1/core/schedules/schedule-1");
  assert.equal(calls[0].options.method, "DELETE");
  assert.equal(calls[0].options.headers.Authorization, "Bearer access-1");
});

test("schedule update sends only editable fields to the owned resource", async () => {
  const calls = [];
  const schedules = new ScheduleClient({
    authClient: { getAccessToken: () => "access-1" },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({ id: "schedule-1", title: "수정" }), { status: 200 });
    },
  });
  await schedules.update("schedule-1", { title: "수정", location: null }, "retry-key", 7);
  assert.equal(calls[0].url, "https://api.ggang.cloud/v1/core/schedules/schedule-1");
  assert.equal(calls[0].options.method, "PATCH");
  assert.equal(calls[0].options.headers.Authorization, "Bearer access-1");
  assert.equal(calls[0].options.headers["If-Match"], '"7"');
  assert.deepEqual(JSON.parse(calls[0].options.body), { title: "수정", location: null });
});

test("notify test delivery uses the configured notify audience and idempotency key", async () => {
  let call;
  const notify = new NotifyClient({ authClient: { getAccessToken: () => "notify-access", sessionVersion: 0, hasSession: () => true }, basePath: "https://api.example.test/v1/notify", fetchImpl: async (url, options) => { call = { url, options }; return Response.json({ notification_id: "n1", status: "pending" }, { status: 202 }); } });
  const result = await notify.sendTest("channel-1", "stable-key");
  assert.deepEqual(result, { notification_id: "n1", status: "pending" });
  assert.equal(call.url, "https://api.example.test/v1/notify/notifications/test");
  assert.equal(call.options.headers.Authorization, "Bearer notify-access");
  assert.equal(call.options.headers["Idempotency-Key"], "stable-key");
  assert.deepEqual(JSON.parse(call.options.body), { channel_id: "channel-1" });
});

test("concurrent schedule 401s share one refresh and retry once with the same create key", async () => {
  const session = storage();
  let releaseRefresh;
  let refreshCount = 0;
  const auth = new AuthClient({
    storage: session,
    fetchImpl: async (url) => {
      if (url.endsWith("/refresh")) {
        refreshCount++;
        await new Promise((resolve) => { releaseRefresh = resolve; });
        return tokenResponse("access-2", "refresh-2");
      }
      return tokenResponse();
    },
  });
  await auth.login({ email: "user@example.com", password: "secret" });
  const calls = [];
  const schedules = new ScheduleClient({
    authClient: auth,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return options.headers.Authorization === "Bearer access-1"
        ? new Response(null, { status: 401 })
        : new Response(JSON.stringify({ id: "schedule-1" }), { status: 201 });
    },
  });
  const first = schedules.create({ title: "Meeting" }, "create-key");
  const second = schedules.create({ title: "Meeting" }, "create-key");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(refreshCount, 1);
  releaseRefresh();
  assert.deepEqual(await Promise.all([first, second]), [{ id: "schedule-1" }, { id: "schedule-1" }]);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map(({ options }) => options.headers["Idempotency-Key"]), Array(4).fill("create-key"));
  assert.deepEqual(calls.map(({ options }) => options.body), Array(4).fill('{"title":"Meeting"}'));
  assert.deepEqual(calls.map(({ options }) => options.headers.Authorization), ["Bearer access-1", "Bearer access-1", "Bearer access-2", "Bearer access-2"]);
});

test("PATCH 401 refreshes once before its single retry", async () => {
  let refreshCalls = 0;
  const auth = new AuthClient({
    storage: storage(),
    fetchImpl: async (url) => {
      if (url.endsWith("/refresh")) {
        refreshCalls++;
        return tokenResponse("access-2", "refresh-2");
      }
      return tokenResponse();
    },
  });
  await auth.login({ email: "user@example.com", password: "secret" });
  const calls = [];
  const schedules = new ScheduleClient({
    authClient: auth,
    fetchImpl: async (_url, options) => {
      calls.push(options.headers.Authorization);
      return new Response(options.headers.Authorization === "Bearer access-1" ? null : JSON.stringify({ id: "schedule-1" }), {
        status: options.headers.Authorization === "Bearer access-1" ? 401 : 200,
      });
    },
  });
  await schedules.update("schedule-1", { title: "Meeting" });
  assert.equal(refreshCalls, 1);
  assert.deepEqual(calls, ["Bearer access-1", "Bearer access-2"]);
});

test("a late refresh response cannot restore a logged-out session", async () => {
  let releaseRefresh;
  const auth = new AuthClient({
    storage: storage(),
    fetchImpl: async (url) => url.endsWith("/refresh")
      ? new Promise((resolve) => { releaseRefresh = () => resolve(tokenResponse("access-2", "refresh-2")); })
      : tokenResponse(),
  });
  await auth.login({ email: "user@example.com", password: "secret" });
  const pending = auth.refresh();
  auth.clear();
  releaseRefresh();
  assert.equal(await pending, null);
  assert.equal(auth.hasSession(), false);
});

test("an old schedule request is not retried after a different login", async () => {
  let rejectOldRequest;
  let logins = 0;
  const auth = new AuthClient({
    storage: storage(),
    fetchImpl: async () => tokenResponse(`access-${++logins}`, `refresh-${logins}`),
  });
  await auth.login({ email: "first@example.com", password: "secret" });
  const calls = [];
  const schedules = new ScheduleClient({
    authClient: auth,
    fetchImpl: async (url, options) => {
      calls.push(options.headers.Authorization);
      return new Promise((resolve) => { rejectOldRequest = () => resolve(new Response(null, { status: 401 })); });
    },
  });
  const pending = schedules.list();
  auth.clear();
  await auth.login({ email: "second@example.com", password: "secret" });
  rejectOldRequest();
  await assert.rejects(pending, /HTTP 401/);
  assert.deepEqual(calls, ["Bearer access-1"]);
});

test("a pending refresh cannot retry an old request under a new login", async () => {
  let releaseRefresh;
  let logins = 0;
  const auth = new AuthClient({
    storage: storage(),
    fetchImpl: async (url) => url.endsWith("/refresh")
      ? new Promise((resolve) => { releaseRefresh = () => resolve(tokenResponse("late-access", "late-refresh")); })
      : tokenResponse(`access-${++logins}`, `refresh-${logins}`),
  });
  await auth.login({ email: "first@example.com", password: "secret" });
  const calls = [];
  const schedules = new ScheduleClient({
    authClient: auth,
    fetchImpl: async (url, options) => {
      calls.push(options.headers.Authorization);
      return new Response(null, { status: 401 });
    },
  });
  const pending = schedules.list();
  await new Promise((resolve) => setImmediate(resolve));
  auth.clear();
  await auth.login({ email: "second@example.com", password: "secret" });
  releaseRefresh();
  await assert.rejects(pending, /HTTP 401/);
  assert.equal(auth.getAccessToken(), "access-2");
  assert.deepEqual(calls, ["Bearer access-1"]);
});

test("bounded lists and exports omit all sources, and reject unscoped list results", async () => {
  const calls = [];
  const schedules = [];
  const client = new ScheduleClient({
    authClient: { getAccessToken: () => "test" },
    fetchImpl: async (url) => {
      const request = new URL(url);
      calls.push(request.searchParams);
      if (!request.pathname.endsWith(".ics")) return Response.json({ schedules });
      const source = request.searchParams.get("source");
      const marker = source ? "X-PLANNED-SOURCE:" + source + "\r\n" : "";
      return new Response("BEGIN:VCALENDAR\r\n" + marker + "END:VCALENDAR\r\n");
    }
  });
  const dates = { from: "2030-04-01T00:00:00Z", to: "2030-04-02T00:00:00Z" };
  for (const source of ["", "manual", "ics", "ai"]) {
    await client.listPage({ ...dates, source });
    await client.exportICS({ ...dates, source, timezone: "Asia/Seoul" });
    assert.equal(calls.at(-1).get("timezone"), "Asia/Seoul");
    assert.deepEqual(calls.splice(0).map((query) => query.get("source")), [source || null, source || null]);
  }
  for (const item of [{ id: "missing" }, { id: "other", source: "manual" }]) {
    schedules.splice(0, schedules.length, item);
    await assert.rejects(client.listPage({ ...dates, source: "ics" }), { cause: "source_mismatch" });
  }
});

test("history requests keep the schedule filter separate from account history", async () => {
  const queries = [];
  const client = new NotifyClient({
    authClient: { getAccessToken: () => "test" },
    fetchImpl: async (url, options) => {
      assert.equal(options.method, "GET");
      queries.push(Object.fromEntries(new URL(url, "https://api.example.test").searchParams));
      return Response.json({ notifications: [] });
    }
  });
  const id = "12345678-1234-4567-890a-123456789abc";
  await client.history("from", "to", id);
  await client.history("from", "to");
  assert.deepEqual(queries, [{ from: "from", to: "to", schedule_id: id }, { from: "from", to: "to" }]);
});

test("upcoming previews validate the server window, schedule scope, ordering and delivery hints", async () => {
  const id = "12345678-1234-4567-890a-123456789abc";
  const first = "12345678-1234-4567-890a-123456789001";
  const second = "12345678-1234-4567-890a-123456789002";
  const row = {
    schedule_id: id, id: first, dispatch_id: first, scheduled_at: "2031-01-01T00:00:00.000Z",
    channel: "telegram", status: "pending", is_test: false, quiet_hours_match: true, delivery_hint: "quiet_hours",
  };
  const next = { ...row, id: second, dispatch_id: second };
  const valid = {
    from: "2031-01-01T00:00:00.000Z", to: "2031-01-31T00:00:00.000Z", timezone: "UTC",
    view: "upcoming", has_more: false, schedule_id: id, notifications: [row, next],
  };
  let payload = valid;
  const client = new NotifyClient({
    authClient: { getAccessToken: () => "test" },
    fetchImpl: async (url, options) => {
      assert.equal(options.method, "GET");
      assert.equal(options.headers.Authorization, "Bearer test");
      assert.deepEqual(Object.fromEntries(new URL(url, "https://api.example.test").searchParams),
        { view: "upcoming", days: "30", limit: "100", schedule_id: id });
      return Response.json(payload);
    },
  });
  assert.deepEqual(await client.upcoming(id), valid);
  for (const malformed of [
    { view: undefined }, { schedule_id: undefined }, { timezone: "Unknown/Zone" }, { has_more: true },
    { to: "2031-02-01T00:00:00.000Z" }, { notifications: [row, row] }, { notifications: [next, row] },
    ...[{ schedule_id: first }, { status: "sent" }, { is_test: true }, { quiet_hours_match: "true" },
      { delivery_hint: "eligible" }, { delivery_hint: "sent" }, { scheduled_at: valid.to },
      { channel: "email" }, { channel: "<svg>" }, { scheduled_at: "2031-02-30T00:00:00.000Z" }]
      .map((change) => ({ notifications: [{ ...row, ...change }] })),
  ]) {
    payload = { ...valid, ...malformed };
    await assert.rejects(client.upcoming(id), /예정 알림/);
  }
});

test("scoped calendar export requires one matching calendar-level marker before events", async () => {
  const marker = "X-PLANNED-SOURCE:ai";
  const event = "BEGIN:VEVENT\n" + marker + "\nEND:VEVENT";
  for (const body of ["", "X-PLANNED-SOURCE:manual", marker + "\n" + marker, event, marker + "\n" + event]) {
    const client = new ScheduleClient({
      authClient: { getAccessToken: () => "test" },
      fetchImpl: async () => new Response("BEGIN:VCALENDAR\n" + body + "\nEND:VCALENDAR\n")
    });
    await assert.rejects(client.exportICS({ from: "from", to: "to", source: "ai" }), { cause: "source_mismatch" });
  }
});
