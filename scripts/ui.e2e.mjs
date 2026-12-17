import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const apiOrigin = "https://api.example.test";
const tokens = { access_token: "test-access", refresh_token: "test-refresh", expires_in: 3600 };

// No account or schedule is written to a real service by these browser checks.

async function mockApi(page) {
  await page.clock.install({ time: new Date("2030-06-01T00:00:00Z") });
  const state = { loginStatus: 200, registerStatus: 201, registerMessage: "Invalid email", refreshStatus: 200, listStatus: 200, notificationHistoryStatus: 200, notifyCapabilitiesStatus: 200, notifyChannelsStatus: 200, icsPreviewStatus: 201, icsConfirmStatus: 201, requestId: null, serviceStatus: { schedules: "available", followup: "available" }, saveStatus: 201, saveResponseLost: false, createResults: new Map(), failTitle: null, extractStatus: 200, extractErrorCode: "extraction_failed", extractCandidates: [], extractGate: null, extractTruncated: false, updateStatus: 200, deleteStatus: 204, deleteGate: null, detailGate: null, detailStatus: 200, reminderStatus: 201, reminderGate: null, accountPatchGate: null, passwordChangeGate: null, sessionDeleteGate: null, reminders: [], notifyChannels: [], sessions: [{ family_id: "session-a", created_at: "2026-01-01T00:00:00Z", last_active_at: "2026-01-02T00:00:00Z" }], account: { id: "test-user", email: "browser@example.test", display_name: "Test User", timezone: "Asia/Seoul" }, schedules: [], calls: [] };
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === "127.0.0.1" && url.pathname.startsWith("/")) {
      if (url.pathname !== "/runtime-config.js") return route.continue();
      return route.fulfill({ contentType: "text/javascript", body: `window.appConfig = ${JSON.stringify({
        version: "browser-test",
        authBasePath: `${apiOrigin}/v1/auth`,
        scheduleBasePath: `${apiOrigin}/v1/core`,
        notifyBasePath: `${apiOrigin}/v1/notify`
      })};` });
    }
    if (url.origin !== apiOrigin) return route.abort();
    const method = request.method();
    let body;
    try { body = request.postDataJSON(); } catch { body = null; }
    state.calls.push({ path: url.pathname, method, body, headers: request.headers(), query: url.search });
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': request.headers().origin, 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Authorization,Content-Type,Idempotency-Key,X-Gemini-Key,X-Deletion-Receipt' } });
    if (url.pathname.endsWith("/login")) {
      if (state.loginStatus === 200) state.account = body.email === "second@example.test" ? { id: "user-b", email: body.email, display_name: "User B", timezone: "UTC" } : { id: "test-user", email: body.email, display_name: "Test User", timezone: "Asia/Seoul" };
      return route.fulfill({ status: state.loginStatus, json: state.loginStatus === 200 ? tokens : { error: "invalid_credentials" } });
    }
    if (url.pathname.endsWith("/refresh")) {
      await state.refreshGate;
      return route.fulfill({ status: state.refreshStatus, json: state.refreshStatus === 200 ? tokens : { error: "invalid_refresh_token" } });
    }
    if (url.pathname.endsWith("/register")) return route.fulfill({ status: state.registerStatus, json: state.registerStatus === 201 ? { id: "test-user", verification_required: true } : state.registerStatus === 400 ? { statusCode: 400, error: "Bad Request", message: state.registerMessage } : { error: "email_already_registered" } });
    if (url.pathname === "/v1/auth/account" && method === "GET") return route.fulfill({ status: 200, json: state.account });
    if (url.pathname === "/v1/auth/account/planning" && ["GET", "PUT"].includes(method)) {
      if (state.planningGate) await state.planningGate;
      if (state.planningStatus) return route.fulfill({ status: state.planningStatus, json: { error: "unavailable" } });
      const hours = { start_time: "09:00", end_time: "18:00", duration_minutes: 60 };
      if (method === "PUT") {
        const { if_version, ...fields } = body;
        if (state.planningVersion && state.planningVersion !== if_version)
          return route.fulfill({ status: 412, json: { error: "planning_changed" } });
        state.planning = fields.reset ? hours : fields;
        if (state.planningVersion) state.planningVersion = "c".repeat(64);
      }
      return route.fulfill({ json: { ...(state.planning || hours), timezone: state.account.timezone, version: state.planningVersion } });
    }
    if (url.pathname === "/v1/auth/account" && method === "DELETE") return route.fulfill({ status: 202, json: { deletion_receipt: "opaque-receipt" } });
    if (url.pathname === "/v1/auth/account/deletion" && method === "GET") {
      await state.receiptGate;
      return route.fulfill({ status: request.headers()["x-deletion-receipt"] === "opaque-receipt" ? 200 : 404, json: { status: "deleting" } });
    }
    if (url.pathname === "/v1/auth/account/deletion/unverified" && method === "POST") return route.fulfill({ status: 202, json: { accepted: true, deletion_receipt: "opaque-receipt" } });
    if (url.pathname === "/v1/auth/email/verification/request" && method === "POST") return route.fulfill({ status: 202, json: {} });
    if (url.pathname === "/v1/auth/email/verification/confirm" && method === "POST") return route.fulfill({ status: 200, json: { verified: true } });
    if (url.pathname === "/v1/auth/password/reset/request" && method === "POST") return route.fulfill({ status: 202, json: {} });
    if (url.pathname === "/v1/auth/password/reset" && method === "POST") return route.fulfill({ status: 204 });
    if (url.pathname === "/v1/auth/account/email-change" && method === "POST") return route.fulfill({ status: 202, json: {} });
    if (url.pathname === "/v1/auth/account" && method === "PATCH") { const original = { ...state.account }; if (state.accountPatchGate) await state.accountPatchGate; const updated = { ...original, ...body }; if (state.account.id === original.id) state.account = updated; return route.fulfill({ status: 200, json: updated }); }
    if (url.pathname === "/v1/auth/password/change" && method === "POST") { if (state.passwordChangeGate) await state.passwordChangeGate; return route.fulfill({ status: 204 }); }
    if (url.pathname.endsWith("/logout")) return route.fulfill({ status: 204 });
    if (url.pathname === "/v1/auth/sessions" && method === "GET") return route.fulfill({ status: 200, json: { sessions: state.sessions } });
    if (url.pathname.startsWith("/v1/auth/sessions/") && method === "PATCH") {
      if (state.labelGate) await state.labelGate;
      const id = decodeURIComponent(url.pathname.split("/").at(-1));
      const session = state.sessions.find((row) => row.family_id === id);
      if (!session || state.labelStatus) return route.fulfill({ status: state.labelStatus || 404, json: { error: "label_unavailable" } });
      session.label = body.label;
      return route.fulfill({ status: 200, json: { family_id: id, label: body.label } });
    }
    if (url.pathname === "/v1/auth/sessions/revoke-others" && method === "POST") return route.fulfill({ status: 204 });
    if (url.pathname.startsWith("/v1/auth/sessions/") && method === "DELETE") { if (state.sessionDeleteGate) await state.sessionDeleteGate; state.sessions = state.sessions.filter((session) => session.family_id !== decodeURIComponent(url.pathname.split("/").at(-1))); return route.fulfill({ status: 204 }); }
    if (url.pathname === "/v1/core/status") return route.fulfill({ status: state.serviceStatus.schedules === "unavailable" ? 503 : 200, json: state.serviceStatus });
    if (url.pathname === "/v1/notify/capabilities") return route.fulfill({ status: state.notifyCapabilitiesStatus, json: state.notifyCapabilitiesStatus === 200 ? { delivery_enabled: true, channels: { telegram: { configured: true, available: true } } } : { error: "notify_unavailable" } });
    if (url.pathname === "/v1/notify/channels" && method === "GET") return route.fulfill({ status: state.notifyChannelsStatus, json: state.notifyChannelsStatus === 200 ? { channels: state.notifyChannels, available: true } : { error: "notify_unavailable" } });
    if (url.pathname === "/v1/notify/channels/telegram/connect" && method === "POST") return route.fulfill({ status: 200, json: { channel_id: "channel-1", verification_url: "https://t.me/test_bot?start=one-time", expires_at: "2030-06-01T01:00:00Z" } });
    if (url.pathname.startsWith("/v1/notify/channels/") && url.pathname.endsWith("/consent") && method === "PATCH") { const channel = state.notifyChannels.find((item) => item.id === url.pathname.split("/")[4]); if (channel) channel.consent = body.enabled; return route.fulfill({ status: 200, json: { id: channel?.id, consent: body.enabled, consented_at: "2030-06-01T00:00:00Z" } }); }
    if (url.pathname.startsWith("/v1/notify/channels/") && method === "DELETE") { state.notifyChannels = state.notifyChannels.filter((item) => item.id !== url.pathname.split("/").at(-1)); return route.fulfill({ status: 204 }); }
    if (url.pathname === "/v1/notify/preferences/notifications" && method === "PUT") return route.fulfill({ status: 200, json: { ...body, timezone: "Asia/Seoul" } });
    if (url.pathname === "/v1/notify/preferences/notifications" && method === "GET") return route.fulfill({ status: 200, json: { quiet_hours: null, timezone: "Asia/Seoul" } });
    if (url.pathname === "/v1/notify/notifications/test" && method === "POST") return route.fulfill({ status: 202, json: { notification_id: "test-1", status: "pending" } });
    if (url.pathname === "/v1/notify/notifications") {
      if (url.searchParams.get("view") === "upcoming") {
        if (state.upcomingGate) await state.upcomingGate;
        if (state.upcomingStatus) return route.fulfill({ status: state.upcomingStatus,
          json: { error: state.upcomingStatus === 400 ? "invalid_cursor" : "upcoming_incomplete" } });
        return route.fulfill({ status: 200, json: state.upcomingPayload ?? reminderPreview([]) });
      }
      if (url.searchParams.get("view") === "recent") {
        if (state.legacyHistory) return route.fulfill({ status: 400, json: { error: "invalid_upcoming_query" } });
        const payload = state.recentPayload ?? recentPage(0, 0, null);
        if (state.recentGate) await state.recentGate;
        const status = state.notificationHistoryStatus;
        return route.fulfill({ status, json: status === 200 ? payload :
          { error: status === 400 ? "invalid_cursor" : "history_incomplete" } });
      }
      if (state.historyGate) await state.historyGate;
      return route.fulfill({ status: state.notificationHistoryStatus, json: state.notificationHistoryStatus === 200 ? state.historyPayload ?? { notifications: [] } : { error: "history_incomplete" } });
    }
    if (url.pathname === "/v1/core/schedules/extract") {

      const candidates = state.extractCandidates;
      if (state.extractGate) await state.extractGate;
      return route.fulfill({ status: state.extractStatus, json: state.extractStatus === 200 ? { candidates, truncated: state.extractTruncated } : { error: state.extractErrorCode } });
    }
    if (url.pathname === "/v1/core/schedules/recurrence/preview" && method === "POST") return route.fulfill({ status: 200, json: { occurrences: [{ index: 1, start_at: body.local_start_at, end_at: body.local_end_at }, { index: 2, start_at: "2030-06-16T09:00:00", end_at: "2030-06-16T10:00:00" }], skipped: [{ local_date: "2030-07-31", reason: "month_day_missing" }] } });
    if (url.pathname === "/v1/core/schedules/import/preview" && method === "POST") {
      const data = state.icsPreview ?? importFixture();
      await state.icsPreviewGate;
      return state.icsPreviewStatus === 201 ? route.fulfill({ status: 201, json: data })
        : route.fulfill({ status: state.icsPreviewStatus, json: { error: "preview_expired" } });
    }
    if (url.pathname === "/v1/core/schedules/import/confirm" && method === "POST") {
      await state.icsConfirmGate;
      return state.icsConfirmStatus === 201 ? route.fulfill({ status: 201, json: state.icsResult ?? { schedules: body.item_ids.map(id => ({ id, title: "Imported" })) } })
        : route.fulfill({ status: state.icsConfirmStatus, json: { error: "invalid_import_item" } });
    }
    if (url.pathname === "/v1/core/schedules.ics" && method === "GET") {
      const source = url.searchParams.get("source");
      const marker = source && !state.legacyExport ? "X-PLANNED-SOURCE:" + source + "\r\n" : "";
      return route.fulfill({ status: 200, contentType: "text/calendar; charset=utf-8", body: "BEGIN:VCALENDAR\r\n" + marker + "END:VCALENDAR\r\n" });
    }
    if (url.pathname.includes("/reminders") && method === "POST") {
      if (state.reminderGate) await state.reminderGate;
      const telegramReady = state.notifyCapabilitiesStatus === 200 && state.notifyChannelsStatus === 200 && state.notifyChannels.some((channel) => channel.channel === "telegram" && channel.verified && channel.consent);
      if (body.channel !== "telegram" || !telegramReady) return route.fulfill({ status: 403, json: { error: "reminder_channel_unavailable" } });
      if (state.reminderStatus === 201) state.reminders.push({ id: "test-reminder", ...body });
      return route.fulfill({ status: state.reminderStatus, json: state.reminderStatus === 201 ? { id: "test-reminder" } : { error: "inaccessible" } });
    }
    if (url.pathname === "/v1/core/schedules") {
      if (method === "GET") {
        if (state.listStatus === 0) return route.abort("failed");
        const params = url.searchParams;
        if (params.has("from") && params.has("to")) {
          const from = Date.parse(params.get("from"));
          const to = Date.parse(params.get("to"));
          const filtered = state.schedules.filter((item) => Date.parse(item.start_at) >= from && Date.parse(item.start_at) < to && (!params.has("source") || item.source === params.get("source")) && (!params.has("status") || item.status === params.get("status")) && (!params.has("q") || `${item.title} ${item.location || ""}`.toLocaleLowerCase().includes(params.get("q").toLocaleLowerCase())));
          const offset = Number(params.get("cursor") || 0);
          const limit = Number(params.get("limit") || 20);
          const schedules = filtered.slice(offset, offset + limit);
          const next_cursor = offset + schedules.length < filtered.length ? String(offset + schedules.length) : null;
          return route.fulfill({ status: state.listStatus, headers: state.requestId ? { "X-Request-ID": state.requestId, "Access-Control-Expose-Headers": "X-Request-ID" } : {}, json: { schedules, next_cursor } });
        }
        return route.fulfill({ status: 400, json: { error: "from and to are required" } });
      }
      if (method === "POST") {
        if (state.saveStatus !== 201 || body.title === state.failTitle) return route.fulfill({ status: state.saveStatus !== 201 ? state.saveStatus : 503, json: { error: "unavailable" } });
        const key = request.headers()["idempotency-key"];
        if (key && state.createResults.has(key)) return route.fulfill({ status: 201, json: state.createResults.get(key) });
        const schedule = { id: "test-schedule", revision: 1, ...body, start_at: body.start_at || (body.start_date ? `${body.start_date}T00:00:00Z` : new Date(body.local_start_at).toISOString()), end_at: body.end_at || (body.end_date ? `${body.end_date}T00:00:00Z` : (body.local_end_at ? new Date(body.local_end_at).toISOString() : null)) };
        state.schedules.push(schedule);
        if (key) state.createResults.set(key, schedule);
        if (state.saveResponseLost) { state.saveResponseLost = false; return route.abort("failed"); }
        return route.fulfill({ status: 201, json: schedule });
      }
    }
    if (url.pathname === "/v1/core/schedules/bulk-delete" && method === "POST") {
      if (body.ids.some((id) => !state.schedules.some((schedule) => schedule.id === id))) return route.fulfill({ status: 404, json: { error: "not_found" } });
      state.schedules = state.schedules.filter((schedule) => !body.ids.includes(schedule.id));
      return route.fulfill({ status: 204 });
    }
    if (method === "POST" && url.pathname.match(/^\/v1\/core\/schedules\/[^/]+\/clone$/)) {
      const sourceId = url.pathname.split("/").at(-2);
      const source = state.schedules.find((schedule) => schedule.id === sourceId);
      if (!source) return route.fulfill({ status: 404, json: { error: "not_found" } });
      const created = { ...source, ...body, id: `clone-${source.id}`, revision: 1, reminders: (source.reminders || []).filter((reminder) => reminder.channel === "telegram" && reminder.verified) };
      state.schedules.push(created);
      return route.fulfill({ status: 201, json: created, headers: { ETag: '"1"' } });
    }
    if (method === "GET" && url.pathname === "/v1/core/schedules/week-review") {
      const query = Object.fromEntries(url.searchParams);
      return route.fulfill(state.weekReview ? await state.weekReview(query) : { json: emptyWeek(query) });
    }
    if (method === "GET" && url.pathname.startsWith("/v1/core/schedules/")) {
      if (state.detailGate) await state.detailGate;
      if (state.detailStatus !== 200) return route.fulfill({ status: state.detailStatus, json: { error: "inaccessible" } });
      const schedule = state.schedules.find((item) => item.id === url.pathname.split("/").at(-1));
      return route.fulfill({ status: schedule ? 200 : 404, json: schedule ? { ...schedule, reminders: state.reminders } : { error: "not_found" } });
    }
    if (method === "PATCH" && url.pathname.startsWith("/v1/core/schedules/")) {
      if (state.updateStatus !== 200) return route.fulfill({ status: state.updateStatus, json: { error: "unavailable" } });
      const schedule = state.schedules.find((item) => item.id === url.pathname.split("/").at(-1));
      if (!schedule) return route.fulfill({ status: 404, json: { error: "not_found" } });
      Object.assign(schedule, body);
      return route.fulfill({ status: 200, json: schedule });
    }
    if (method === "DELETE" && url.pathname.startsWith("/v1/core/schedules/")) {
      if (state.deleteGate) await state.deleteGate;
      if (state.deleteStatus !== 204) return route.fulfill({ status: state.deleteStatus, json: { error: "unavailable" } });
      state.schedules = state.schedules.filter((schedule) => schedule.id !== url.pathname.split("/").at(-1));
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ status: 404, json: { error: "unexpected_test_request" } });
  });
  return state;
}

const previewSchedule = "12345678-1234-4567-890a-123456789abc";
const previewDispatch = "12345678-1234-4567-890a-123456789111";
function reminderPreview(rows, extra = {}) {
  return {
    view: "upcoming", from: "2030-06-01T00:00:00.000Z", to: "2030-07-01T00:00:00.000Z",
    timezone: "Asia/Seoul", has_more: false, notifications: rows.map((row) => ({
      id: previewDispatch, dispatch_id: previewDispatch, schedule_id: previewSchedule, is_test: false,
      status: "pending", channel: "telegram", delivery_hint: "quiet_hours", scheduled_at: "2030-06-01T14:00:00.000Z",
      quiet_hours_match: true, ...row,
    })), ...extra,
  };
}

function enableTelegramReminder(state) {
  state.notifyChannels.push({ id: "channel-1", channel: "telegram", verified: true, consent: true, connected_at: "2030-06-01T00:00:00Z", masked_destination: "@sample" });
}

async function login(page, email = "browser@example.test") {
  const form = page.locator("[data-login-form]");
  await form.locator("[name=email]").fill(email);
  await form.locator("[name=password]").fill("Test-password-123!");
  await form.locator("button[type=submit]").click();
}

async function navigate(page, route) {
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  const menu = page.locator("button[data-menu-toggle]").first();
  const link = page.locator(`[data-route="${route}"]`);
  if (!(await link.isVisible()) && await menu.isVisible()) await menu.click();
  await link.click();
}

async function noPageOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
}

test("auth panels, failures, logout and re-login remain usable", async ({ page }, testInfo) => {
  const state = await mockApi(page);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.locator("[data-login-form]")).toBeVisible();
  await expect(page.locator("[data-register-form]")).toBeHidden();
  await expect(page.locator("[data-authenticated]")).toBeHidden();
  await noPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("login.png"), fullPage: true, animations: "disabled" });

  await page.locator('[data-auth-mode="register"]').click();
  await expect(page.locator("[data-login-form]")).toBeHidden();
  await expect(page.locator("[data-register-form]")).toBeVisible();
  await page.locator('[data-auth-mode="login"]').click();
  state.loginStatus = 401;
  await login(page);
  await expect(page.locator("[data-auth-message]")).toContainText("이메일 또는 비밀번호");
  await expect(page.locator("[data-login-form] button[type=submit]")).toBeEnabled();
  state.loginStatus = 200;
  await login(page);
  await expect(page.locator("[data-auth-anonymous]")).toBeHidden();
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  if (testInfo.project.name === "desktop") {
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.locator("[data-logout]")).toBeVisible();
  }
  await expect.poll(() => state.calls.some((call) => call.path.endsWith("/schedules"))).toBe(true);
  await noPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("dashboard-empty.png"), fullPage: true, animations: "disabled" });
  await navigate(page, "create");
  await page.locator("[data-schedule-form] [name=title]").fill("첫 계정의 비공개 초안");
  const menu = page.locator("button[data-menu-toggle]").first();
  if (await menu.isVisible()) await menu.click();
  await page.locator("[data-logout]").click();
  await expect(page.locator("[data-authenticated]")).toBeHidden();
  await expect(page.locator("[data-login-form] button[type=submit]")).toBeEnabled();
  await login(page);
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  await expect(page.locator("[data-schedule-form] [name=title]")).toHaveValue("");
  expect(errors).toEqual([]);
});

test("a cached login shell hands the mail token to the current release exactly once", async ({ page }) => {
  const refresh = await readFile(new URL("../public/mail-link-refresh.js", import.meta.url), "utf8");
  await page.route("**/runtime-config.js", route => route.fulfill({
    contentType: "text/javascript",
    body: 'window.appConfig={version:"dev",authBasePath:"/test-auth"};\n' + refresh,
  }));
  await page.route("**/account/action", route => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><script src="/runtime-config.js"></script><h1>Old login page</h1>',
  }));
  const calls = [];
  await page.route("**/test-auth/email/verification/confirm", route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { verified: true } });
  });
  await page.goto("/account/action#token=cached%2Btoken&action=verify", { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: "이메일 인증 완료" })).toBeVisible();
  expect(calls).toEqual([{ token: "cached+token" }]);
  await expect(page).toHaveURL(/\/$/);
});

test("an incomplete mail link shows recovery instead of a login form", async ({ page }) => {
  await mockApi(page);
  await page.goto("/account/action/#token=truncated");
  await expect(page.locator("[data-login-form]")).toBeHidden();
  await expect(page.locator("[data-auth-message]")).toContainText("인증 정보가 없는 링크");
  await expect(page.locator("[data-resend-verification]")).toBeVisible();
});

for (const action of ["verify", "email-change"]) {
  test(`mailed ${action} link confirms once and removes the token`, async ({ page }) => {
    await mockApi(page);
    const bodies = [];
    await page.route("**/v1/auth/email/verification/confirm", route => {
      bodies.push(route.request().postDataJSON());
      return route.fulfill({ json: { verified: true } });
    });
    await page.goto(`/account/action#token=a%2Bb%2Fc&action=${action}`);
    await expect(page.locator("[data-auth-message]")).toContainText("이메일 인증을 완료했습니다");
    await expect(page).toHaveURL(/\/$/);
    await page.reload();
    expect(bodies).toEqual([{ token: "a+b/c" }]);
  });
}

test("login exposes verification resend without an old email link or password", async ({ page }) => {
  await mockApi(page);
  const bodies = [];
  await page.route("**/v1/auth/email/verification/request", route => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: {} });
  });
  await page.goto("/");
  await page.getByRole("link", { name: "인증 메일 다시 받기" }).click();
  await expect(page).toHaveURL(/\/account\/resend-verification$/);
  await page.reload();
  await expect(page.locator("[data-login-form]")).toBeHidden();
  await page.getByLabel("가입 이메일").fill("user@example.test");
  await page.getByRole("button", { name: "인증 메일 다시 받기" }).click();
  await expect(page.locator("[data-auth-message]")).toContainText("새 인증 메일");
  expect(bodies).toEqual([{ email: "user@example.test" }]);
});

test("expired signup link allows requesting a fresh link", async ({ page }) => {
  await mockApi(page);
  await page.route("**/v1/auth/email/verification/confirm", route => route.fulfill({ status: 400, json: {} }));
  await page.route("**/v1/auth/email/verification/request", route => route.fulfill({ status: 202, json: {} }));
  await page.goto("/account/action#token=expired&action=verify");
  await expect(page.locator("[data-auth-message]")).toContainText("만료되었거나 이미 사용");
  const form = page.locator("[data-resend-verification]");
  await form.locator("input").fill("user@example.test");
  await form.locator("button").click();
  await expect(page.locator("[data-auth-message]")).toContainText("새 인증 메일");
});

test("mailed reset link opens the reset form and submits the token", async ({ page }) => {
  await mockApi(page);
  let body;
  await page.route("**/v1/auth/password/reset", route => {
    body = route.request().postDataJSON();
    return route.fulfill({ json: {} });
  });
  await page.goto("/account/action#token=reset-token&action=reset");
  const form = page.locator("[data-reset-password]");
  await expect(page.locator("[data-login-form]")).toBeHidden();
  await form.locator("input").fill("New-password-123!");
  await form.locator("button").click();
  await expect(page.locator("[data-auth-message]")).toContainText("비밀번호를 변경했습니다");
  expect(body).toEqual({ token: "reset-token", new_password: "New-password-123!" });
});

test("registration requires email verification and does not create a login session", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await page.locator('[data-auth-mode="register"]').click();
  const form = page.locator("[data-register-form]");
  await form.locator("[name=display_name]").fill("Browser Test");
  await form.locator("[name=email]").fill("browser@example.test");
  await form.locator("[name=password]").fill("Test-password-123!");
  await form.locator("[name=password_confirmation]").fill("Test-password-123!");
  await form.locator("button[type=submit]").click();
  await expect(page.locator("[data-login-form]")).toBeVisible();
  await expect(page.locator("[data-auth-message]")).toContainText("인증 메일");
  expect(await page.evaluate(() => sessionStorage.getItem("svc-web.refresh-token"))).toBeNull();
  expect(state.calls.find((call) => call.path.endsWith("/register")).body).toMatchObject({ display_name: "Browser Test", email: "browser@example.test" });
  expect(state.calls.find((call) => call.path.endsWith("/register")).body).not.toHaveProperty("password_confirmation");
  await page.reload();
  await expect(page.locator("[data-login-form]")).toBeVisible();
  expect(state.calls.some((call) => call.path.endsWith("/refresh"))).toBe(false);
});

test("email recovery, token confirmation, and deletion receipts use their safe API contracts", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/#reset=reset-token");
  const resetForm = page.locator("[data-reset-password]");
  await expect(resetForm).toBeVisible();
  await resetForm.locator("[name=new_password]").fill("New-password-123!");
  await resetForm.locator("button[type=submit]").click();
  await expect(page.locator("[data-login-form]")).toBeVisible();
  expect(state.calls.some((call) => call.path === "/v1/auth/password/reset" && call.body.token === "reset-token")).toBe(true);
  await page.locator("[data-toggle-reset]").click();
  await page.locator("[data-reset-request] [name=email]").fill("person@example.test");
  await page.locator("[data-reset-request] button[type=submit]").click();
  expect(state.calls.some((call) => call.path === "/v1/auth/password/reset/request")).toBe(true);
  await page.evaluate(() => { location.hash = "#verify=verify-token"; });
  await page.reload();
  await expect.poll(() => state.calls.some((call) => call.path === "/v1/auth/email/verification/confirm")).toBe(true);
  expect(state.calls.find((call) => call.path === "/v1/auth/email/verification/confirm").body.token).toBe("verify-token");
  await expect(page).toHaveURL(/\/$/);
  const receiptForm = page.locator("[data-deletion-status]");
  await receiptForm.locator("[name=receipt]").fill("opaque-receipt");
  await receiptForm.locator("button[type=submit]").click();
  await expect(receiptForm.locator("[data-deletion-result]")).toContainText("진행 중");
  const poll = state.calls.find((call) => call.path === "/v1/auth/account/deletion");
  expect(poll.headers["x-deletion-receipt"]).toBe("opaque-receipt");
  expect(poll.query).toBe("");
});

test("registration validates fields and routes verified signup to login", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await page.locator('[data-auth-mode="register"]').click();
  const form = page.locator("[data-register-form]");
  await form.locator("[name=display_name]").fill("   ");
  await form.locator("[name=email]").fill("invalid");
  await form.locator("[name=password]").fill("short");
  await form.locator("[name=password_confirmation]").fill("different");
  await form.locator("button[type=submit]").click();
  for (const name of ["display_name", "email", "password", "password_confirmation"])
    await expect(form.locator(`[data-error-for="${name}"]`)).not.toBeEmpty();
  expect(state.calls.filter((call) => call.path.endsWith("/register"))).toHaveLength(0);

  await form.locator("[name=display_name]").fill("  Browser Test  ");
  await form.locator("[name=email]").fill("browser@example..test");
  await form.locator("[name=password]").fill("Test-password-123!");
  await form.locator("[name=password_confirmation]").fill("Test-password-123!");
  await form.locator("button[type=submit]").click();
  await expect(form.locator('[data-error-for="email"]')).toContainText("올바른 이메일 형식");
  expect(state.calls.filter((call) => call.path.endsWith("/register"))).toHaveLength(0);

  await form.locator("[name=email]").fill("  Browser@Example.Test  ");
  state.registerStatus = 400;
  await form.locator("button[type=submit]").click();
  await expect(form.locator('[data-error-for="email"]')).toContainText("입력값을 확인하세요");
  state.registerStatus = 409;
  await form.locator("button[type=submit]").click();
  await expect(page.locator("[data-auth-message]")).toContainText("로그인 화면에서 다시 시도하세요");
  state.registerStatus = 201;
  await form.locator("button[type=submit]").click();
  await expect(page.locator("[data-login-form]")).toBeVisible();
  await expect(page.locator("[data-auth-message]")).toContainText("인증 메일");
  await expect(page.locator("[data-login-form] [name=email]")).toHaveValue("browser@example.test");
  expect(state.calls.filter((call) => call.path.endsWith("/register"))).toHaveLength(3);
  expect(state.calls.findLast((call) => call.path.endsWith("/register")).body).toEqual({
    display_name: "Browser Test", email: "browser@example.test", password: "Test-password-123!", timezone: expect.any(String)
  });
});

test("list retry and failed save preserve input, successful save renders escaped data", async ({ page }, testInfo) => {
  const state = await mockApi(page);
  state.schedules = [
    { id: "past", title: "지난 일정", start_at: "2030-05-15T05:30:00Z", location: "온라인", status: "confirmed" },
    { id: "future", title: "프로젝트 회고", start_at: "2030-06-15T05:30:00Z", location: "회의실", status: "confirmed" }
  ];
  state.listStatus = 503;
  await page.goto("/");
  await login(page);
  await expect(page.locator("[data-reload]")).toBeVisible();
  state.listStatus = 200;
  await page.locator("[data-reload]").click();
  await expect(page.locator("[data-reload]")).toBeHidden();
  await expect(page.locator("[data-view]")).toContainText("프로젝트 회고");
  await expect(page.locator("[data-view]")).not.toContainText("지난 일정");
  await page.screenshot({ path: testInfo.outputPath("dashboard-populated.png"), fullPage: true, animations: "disabled" });
  await navigate(page, "schedules");
  await page.locator("[data-toggle-past]").click();
  await expect(page.locator("[data-view]")).toContainText("지난 일정");
  const bounded = new URLSearchParams(state.calls.findLast((call) => call.method === "GET" && call.path.endsWith("/schedules")).query);
  expect(bounded.has("from")).toBe(true);
  expect(bounded.has("to")).toBe(true);
  expect(bounded.get("limit")).toBe("20");
  expect(bounded.get("timezone")).toBe("Asia/Seoul");
  await navigate(page, "create");
  const form = page.locator("[data-schedule-form]");
  const title = '<img src=x onerror="alert(1)"> 회의';
  await form.locator("[name=title]").fill(title);
  await form.locator("[name=start_at]").fill("2030-06-15T14:30");
  await form.locator("[name=location]").fill("온라인");
  await form.locator("[name=description]").fill("실패 후에도 남아 있어야 하는 메모");
  state.saveStatus = 503;
  await form.locator("button[type=submit]").click();
  await expect(form.locator("button[type=submit]")).toBeEnabled();
  await expect(form.locator("[name=title]")).toHaveValue(title);
  await expect(form.locator("[name=description]")).toHaveValue("실패 후에도 남아 있어야 하는 메모");
  await expect(page.locator("[data-view]")).toContainText("저장하지 못");
  await noPageOverflow(page);
  state.saveStatus = 201;
  await form.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/#schedules$/);
  await expect(page.locator("[data-view]")).toContainText(title);
  await expect(page.locator("[data-view] img")).toHaveCount(0);
  const saved = state.calls.findLast((call) => call.method === "POST" && call.path.endsWith("/schedules"));
  expect(saved.headers.authorization).toBe("Bearer test-access");
  expect(saved.headers["idempotency-key"]).toBeTruthy();
  expect(state.calls.filter((call) => call.method === "POST" && call.path.endsWith("/schedules")).map((call) => call.headers["idempotency-key"])).toEqual([saved.headers["idempotency-key"], saved.headers["idempotency-key"]]);
  expect(saved.body).toMatchObject({ title, location: "온라인", status: "confirmed", all_day: false, timezone: "Asia/Seoul", local_start_at: "2030-06-15T14:30:00", source: "manual" });
  await noPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("schedules.png"), fullPage: true, animations: "disabled" });
});

async function logoutFromMenu(page) {
  const menu = page.locator("button[data-menu-toggle]").first();
  if (await menu.isVisible()) await menu.click();
  await page.locator("[data-logout]").click();
  await expect(page.locator("[data-authenticated]")).toBeHidden();
}

test("logout removes nested anonymous deletion fields, receipts and late lookup results", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  const panel = page.locator("[data-auth-anonymous] details");
  await panel.locator("summary").click();
  await panel.locator("[name=email]").fill("private@example.test");
  await panel.locator("[name=password]").fill("not-for-the-next-account");
  await panel.locator("[name=confirm]").check();
  const receipt = page.locator("[data-deletion-status]");
  await receipt.locator("[name=receipt]").fill("opaque-receipt");
  await receipt.locator("button").click();
  await expect(receipt.locator("[data-deletion-result]")).toContainText("진행 중");
  let release;
  state.receiptGate = new Promise(resolve => { release = resolve; });
  await receipt.locator("button").click();
  await expect.poll(() => state.calls.filter(call => call.path.endsWith("/account/deletion")).length).toBe(2);
  await login(page);
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  await logoutFromMenu(page);
  await expect(receipt.locator("[data-deletion-result]")).toBeEmpty();
  const pending = page.waitForResponse(res => res.url().endsWith("/account/deletion"));
  release();
  await (await pending).finished();
  await expect(panel).toHaveJSProperty("open", false);
  await expect(panel.locator("[name=email]")).toHaveValue("");
  await expect(panel.locator("[name=password]")).toHaveValue("");
  await expect(panel.locator("[name=confirm]")).not.toBeChecked();
  await expect(receipt.locator("[name=receipt]")).toHaveValue("");
  await expect(receipt.locator("[data-deletion-result]")).toBeEmpty();
  await expect(receipt.locator("button")).toBeEnabled();
});

test("account deletion presents the new receipt after clearing the old session", async ({ page }) => {
  await mockApi(page);
  await page.addInitScript(() => { window.confirm = () => true; });
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  await expect(page.locator("[data-account-form] [name=display_name]")).toHaveValue("Test User");
  const form = page.locator("[data-delete-account-form]");
  await form.locator("[name=current_password]").fill("Test-password-123!");
  await form.locator("[name=confirm]").check();
  await form.locator("button").click();
  const receipt = page.locator("[data-deletion-status]");
  await expect(receipt.locator("[name=receipt]")).toHaveValue("opaque-receipt");
  await receipt.locator("button").click();
  await expect(receipt.locator("[data-deletion-result]")).toContainText("진행 중");
});

async function deferredRestore(page, status) {
  const state = await mockApi(page);
  await page.addInitScript(() => sessionStorage.setItem("svc-web.refresh-token", "previous-account"));
  state.refreshStatus = status;
  let release;
  state.refreshGate = new Promise(resolve => { release = resolve; });
  await page.goto("/");
  await expect.poll(() => state.calls.some(call => call.path.endsWith("/refresh"))).toBe(true);
  return async () => {
    const response = page.waitForResponse(res => res.url().endsWith("/refresh"));
    release();
    await (await response).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
}

test("a normal restore opens the saved account", async ({ page }) => {
  const release = await deferredRestore(page, 200);
  await release();
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("svc-web.refresh-token"))).toBe(tokens.refresh_token);
});

test("a failed restore cannot sign out a later account or erase its draft", async ({ page }) => {
  const release = await deferredRestore(page, 401);
  await login(page, "second@example.test");
  await navigate(page, "create");
  const title = page.locator("[data-schedule-form] [name=title]");
  await title.fill("두 번째 계정의 초안");
  await release();
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("svc-web.refresh-token"))).toBe(tokens.refresh_token);
  await expect(title).toHaveValue("두 번째 계정의 초안");
});

test("a successful restore cannot reopen the app after a later logout", async ({ page }) => {
  const release = await deferredRestore(page, 200);
  await login(page, "second@example.test");
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  await logoutFromMenu(page);
  await release();
  await expect(page.locator("[data-authenticated]")).toBeHidden();
  await expect(page.locator("[data-login-form]")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("svc-web.refresh-token"))).toBeNull();
});

test("an expired restore keeps the email already being typed", async ({ page }) => {
  const release = await deferredRestore(page, 401);
  const email = page.locator("[data-login-form] [name=email]");
  await email.fill("new@example.test");
  await release();
  await expect(email).toHaveValue("new@example.test");
  await expect(page.locator("[data-auth-message]")).toContainText("로그인 정보가 만료");
  expect(await page.evaluate(() => sessionStorage.getItem("svc-web.refresh-token"))).toBeNull();
});

test("a rejected refresh clears the private schedule view and prompts a clean sign-in", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "one", title: "첫 계정 전용", status: "confirmed", start_at: "2030-06-01T09:00:00Z" }];
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await expect(page.locator("[data-view]")).toContainText("첫 계정 전용");
  state.listStatus = state.refreshStatus = 401;
  await page.locator("[data-refresh-list]").click();
  await expect(page.locator("[data-authenticated]")).toBeHidden();
  await expect(page.locator("[data-view]")).toBeEmpty();
  await expect(page.locator("[data-login-form]")).toBeVisible();
  await expect(page.locator("[data-login-form] [name=password]")).toHaveValue("");
  await expect(page.locator("body")).toContainText("로그인 정보가 만료되었습니다");
  state.listStatus = state.refreshStatus = 200;
  state.schedules = [];
  await login(page, "someoneelse@example.test");
  await navigate(page, "schedules");
  await expect(page.locator("[data-view]")).not.toContainText("첫 계정 전용");
});

test("expired schedule access is distinct from an empty list", async ({ page }) => {
  const state = await mockApi(page);
  state.listStatus = 401;
  await page.goto("/");
  await login(page);
  await expect(page.locator("[data-view]")).toContainText("로그인이 만료되었습니다");
  await expect(page.locator("[data-view]")).not.toContainText("아직 일정이 없습니다");
});

test("schedule errors distinguish permission, limit, server, and connection", async ({ page }) => {
  const state = await mockApi(page);
  state.listStatus = 403;
  await page.goto("/");
  await login(page);
  for (const [status, message] of [[403, "권한이 없습니다"], [429, "요청이 너무 많습니다"], [503, "서버에 문제가"], [0, "통신이 끊겼습니다"]]) {
    state.listStatus = status;
    if (status !== 403) await page.locator("[data-reload]").click();
    await expect(page.locator("[data-view]")).toContainText(message);
    await expect(page.locator("[data-view]")).not.toContainText("아직 일정이 없습니다");
  }
});

test("schedule failures show the server correlation ID", async ({ page }) => {
  const state = await mockApi(page);
  state.listStatus = 503;
  state.requestId = "123e4567-e89b-12d3-a456-426614174000";
  await page.goto("/");
  await login(page);
  await expect(page.locator("[data-view]")).toContainText(`오류 ID: ${state.requestId}`);
});

test("service status distinguishes followup delay from unavailable schedules", async ({ page }) => {
  const state = await mockApi(page);
  state.serviceStatus = { schedules: "available", followup: "delayed" };
  await page.goto("/");
  await login(page);
  await expect(page.locator("[data-service-status]")).toContainText("일정 기능은 사용 가능하지만 후속 처리 전달이 지연 중");
  state.serviceStatus = { schedules: "unavailable", followup: "delayed" };
  await page.reload();
  await expect(page.locator("[data-service-status]")).toContainText("일정 기능을 현재 사용할 수 없습니다");
  state.serviceStatus = { schedules: "available", followup: "available" };
  await page.reload();
  await expect(page.locator("[data-service-status]")).toBeHidden();
});

test("schedule deletion confirms the title and waits for the server", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "future", title: "프로젝트 회고", start_at: "2030-06-15T05:30:00Z", status: "confirmed" }];
  page.on("dialog", async (dialog) => {
    expect(dialog.message()).toContain("프로젝트 회고");
    expect(dialog.message()).toContain("복구할 수 없습니다");
    await dialog.accept();
  });
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const row = page.locator("tr", { hasText: "프로젝트 회고" });
  state.deleteStatus = 503;
  await row.getByRole("button", { name: "프로젝트 회고 일정 삭제" }).click();
  await expect(page.locator("[data-toast]")).toContainText("삭제하지 못했습니다");
  await expect(row).toBeVisible();
  state.deleteStatus = 204;
  let completeDelete;
  state.deleteGate = new Promise((resolve) => { completeDelete = resolve; });
  await row.getByRole("button", { name: "프로젝트 회고 일정 삭제" }).click();
  await expect(row.getByRole("button", { name: "프로젝트 회고 일정 삭제" })).toBeDisabled();
  await expect(row).toBeVisible();
  completeDelete();
  await expect(row).toHaveCount(0);
  await expect(page.locator("[data-toast]")).toContainText("삭제되었습니다");
  expect(state.calls.findLast((call) => call.method === "DELETE").path).toBe("/v1/core/schedules/future");
  const deletes = state.calls.filter((call) => call.method === "DELETE");
  expect(deletes[0].headers["idempotency-key"]).toBeTruthy();
  expect(deletes[1].headers["idempotency-key"]).toBe(deletes[0].headers["idempotency-key"]);
  await navigate(page, "dashboard");
  await expect(page.locator("[data-view]")).not.toContainText("프로젝트 회고");
});

test("bulk deletion submits selected IDs as one atomic request", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [
    { id: "bulk-a", title: "First", start_at: "2030-06-15T09:00:00Z", status: "confirmed", revision: 1 },
    { id: "bulk-b", title: "Second", start_at: "2030-06-16T09:00:00Z", status: "confirmed", revision: 1 },
  ];
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator('[data-select-schedule="bulk-a"]').check();
  await page.locator('[data-select-schedule="bulk-b"]').check();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("[data-delete-selected]").click();
  await expect(page.locator("[data-view]")).not.toContainText("First");
  const request = state.calls.find((call) => call.path === "/v1/core/schedules/bulk-delete");
  expect(request.method).toBe("POST");
  expect(request.body.ids.sort()).toEqual(["bulk-a", "bulk-b"]);
  expect(request.headers["idempotency-key"]).toBeTruthy();
  expect(state.schedules).toHaveLength(0);
});

test("deleting a recurring occurrence can apply only to it or later occurrences with revision", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "series-2", title: "Weekly", start_at: "2030-06-15T09:00:00Z", status: "confirmed", revision: 4, series_id: "series", occurrence_index: 2, recurrence: { frequency: "WEEKLY", count: 3 } }];
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator('[data-series-delete-scope="series-2"]').selectOption("following");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('[data-delete-id="series-2"]').click();
  const request = state.calls.findLast((call) => call.method === "DELETE" && call.path.includes("series-2"));
  expect(request.query).toBe("?scope=following");
  expect(request.headers["if-match"]).toBe('"4"');
});

test("clone creates a new schedule through the clone API with a new operation key", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "source", title: "Original", start_at: "2030-06-15T09:00:00Z", end_at: null, status: "confirmed", revision: 3, reminders: [{ id: "old", channel: "email", minutes_before: 10 }] }];
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator('[data-detail-id="source"]').click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("[data-clone-schedule]").click();
  await expect.poll(() => state.schedules.some((schedule) => schedule.id === "clone-source")).toBe(true);
  const request = state.calls.find((call) => call.path === "/v1/core/schedules/source/clone");
  expect(request.method).toBe("POST");
  expect(request.body).toEqual({});
  expect(request.headers["idempotency-key"]).toBeTruthy();
  expect(state.schedules.find((schedule) => schedule.id === "clone-source").reminders).toEqual([]);
});

test("recurrence preview sends bounded rule and renders skipped local dates", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "create");
  const form = page.locator("[data-schedule-form]");
  await form.locator('[name="title"]').fill("Weekly meeting");
  await form.locator('[name="start_at"]').fill("2030-06-15T09:00");
  await form.locator('[name="end_at"]').fill("2030-06-15T10:00");
  await form.locator('[name="recurrence_frequency"]').selectOption("WEEKLY");
  await form.locator('[name="recurrence_count"]').fill("2");
  await form.locator("[data-preview-recurrence]").click();
  await expect(form).toContainText("2030-07-31");
  const request = state.calls.find((call) => call.path.endsWith("/recurrence/preview"));
  expect(request.body.recurrence).toEqual({ frequency: "WEEKLY", interval: 1, count: 2 });
});

test("possible duplicate AI candidate requires explicit confirmation", async ({ page }) => {
  const state = await mockApi(page);
  state.extractCandidates = [{ title: "Overlap", start_at: "2030-06-15T09:00:00Z", end_at: null, all_day: false, issues: ["possible_duplicate"] }];
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  await page.locator("[data-extract-form] [name=text]").fill("Overlap");
  await page.locator("[data-extract-form] [name=api_key]").fill("private-test-key");
  await page.locator("[data-extract-form] button[type=submit]").click();
  await expect.poll(() => state.calls.some((call) => call.path.endsWith("/extract"))).toBe(true);
  await expect(page.locator("[data-candidate]")).toHaveCount(1);
  await expect(page.locator("[data-candidate]")).toContainText("겹치는 기존 일정");
  await page.locator("[data-candidates-form] button[type=submit]").click();
  expect(state.schedules).toHaveLength(0);
  await page.locator('[data-candidate] [name="confirmed"]').check();
  await page.locator("[data-candidates-form] button[type=submit]").click();
  await expect(page.locator("[data-candidate]")).toContainText("저장됨");
  expect(state.schedules).toHaveLength(1);
});

function importFixture() {
  const item = { start_at: "2030-06-15T09:00:00Z", all_day: false, timezone: "Asia/Seoul", status: "confirmed", issues: null, possible_duplicates: false };
  return {
    preview_id: "3cb61cc5-fc3e-4eb4-b1ee-8da2ecf31799", expires_at: "2030-06-01T00:30:00Z", duplicate_file: true,
    events: [
      { ...item, item_id: "3cb61cc5-fc3e-4eb4-b1ee-8da2ecf31701", title: "Imported" },
      { ...item, item_id: "3cb61cc5-fc3e-4eb4-b1ee-8da2ecf31702", title: "휴일", possible_duplicates: true, issues: [],
        start_at: "2030-06-14T15:00:00Z", all_day: true, start_date: "2030-06-15", end_date: "2030-06-17" },
      { ...item, item_id: "3cb61cc5-fc3e-4eb4-b1ee-8da2ecf31703", title: "<img src=x>", issues: ["missing_or_duplicate_dtstart", "unsupported_property:x-test"] },
    ],
  };
}

test("logout clears the previous account's iCalendar file, private titles and import choices", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator("[data-ics-file]").setInputFiles({ name: "private.ics", mimeType: "text/calendar", buffer: Buffer.from("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n") });
  await expect(page.locator("[data-ics-confirm]")).toBeVisible();
  await expect(page.locator("[data-view]")).toContainText("Imported");
  const menu = page.locator("button[data-menu-toggle]").first();
  if (await menu.isVisible()) await menu.click();
  await page.locator("[data-logout]").click();
  await expect(page.locator("[data-authenticated]")).toBeHidden();
  await login(page, "second@example.test");
  await navigate(page, "schedules");
  await expect(page.locator("[data-ics-file]")).toBeVisible();
  expect(await page.locator("[data-ics-confirm]").count()).toBe(0);
  await expect(page.locator("[data-view]")).not.toContainText("Imported");
  expect(state.calls.filter((call) => call.path.endsWith("/import/confirm"))).toHaveLength(0);
});

test("iCalendar import previews before selected events are confirmed", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator("[data-ics-file]").setInputFiles({ name: "events.ics", mimeType: "text/calendar", buffer: Buffer.from("BEGIN:VCALENDAR\\r\\nEND:VCALENDAR\\r\\n") });
  await expect(page.locator("[data-ics-confirm]")).toBeVisible();
  const panel = page.locator(".ics-preview");
  await expect(panel).toContainText("이전에 읽은 파일");
  await expect(panel).toContainText("종일 · 2030-06-15 ~ 2030-06-16");
  await expect(panel).toContainText("중복 의심");
  await expect(panel).toContainText("시작일이 없거나");
  await expect(panel).toContainText("속성");
  await expect(panel.locator("img")).toHaveCount(0);
  const boxes = panel.getByRole("checkbox");
  await expect(boxes.nth(0)).toBeChecked();
  await expect(boxes.nth(1)).not.toBeChecked();
  await expect(boxes.nth(2)).toBeDisabled();
  await panel.getByText("선택 해제").click();
  await expect(page.locator("[data-ics-confirm]")).toBeDisabled();
  await panel.getByText("선택 가능 항목 전체").click();
  await expect(panel).toContainText("선택 2건");
  await panel.getByText("중복 의심 제외").click();
  await expect(boxes.nth(1)).not.toBeChecked();
  await boxes.nth(1).focus();
  await page.keyboard.press("Space");
  await boxes.nth(0).uncheck();
  await page.locator("[data-refresh-list]").click();
  await expect(boxes.nth(1)).toBeChecked();
  await expect(boxes.nth(0)).not.toBeChecked();
  await expect(panel).toContainText("선택 1건");
  expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await panel.screenshot({ path: test.info().outputPath("preview.png"), style: "[data-toast] {visibility: hidden}" });
  expect(state.calls.some(call => call.path.endsWith("/import/confirm"))).toBe(false);
  const preview = state.calls.find((call) => call.path.endsWith("/import/preview"));
  expect(preview.method).toBe("POST");
  expect(preview.headers["content-type"]).toContain("multipart/form-data");
  let release;
  state.icsConfirmGate = new Promise(resolve => { release = resolve; });
  await page.locator("[data-ics-confirm]").evaluate(button => { button.click(); button.click(); });
  await expect(page.locator("[data-ics-file]")).toBeDisabled();
  await expect(page.locator("[data-ics-close]")).toBeDisabled();
  release();
  await expect(page.locator("[data-view]")).toContainText("가져오기를 완료");
  const confirmations = state.calls.filter((call) => call.path.endsWith("/import/confirm"));
  expect(confirmations).toHaveLength(1);
  const [confirm] = confirmations;
  expect(confirm.body).toEqual({ preview_id: importFixture().preview_id, item_ids: [importFixture().events[1].item_id] });
  expect(confirm.headers["idempotency-key"]).toBeTruthy();
});

test("iCalendar import ignores superseded uploads and closes without writing", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const input = page.locator("[data-ics-file]");
  const upload = name => input.setInputFiles({ name, mimeType: "text/calendar", buffer: Buffer.from("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n") });
  let release;
  state.icsPreviewGate = new Promise(resolve => { release = resolve; });
  await upload("slow.ics");
  await expect.poll(() => state.calls.some(call => call.path.endsWith("/import/preview"))).toBe(true);
  state.icsPreviewGate = null;
  state.icsPreview = importFixture();
  state.icsPreview.events[0].title = "새 파일 일정";
  await upload("new.ics");
  const panel = page.locator(".ics-preview");
  await expect(panel).toContainText("새 파일 일정");
  const response = page.waitForResponse(res => res.url().endsWith("/import/preview"));
  release();
  await (await response).finished();
  await expect(panel).toContainText("new.ics");
  await panel.getByText("미리보기 닫기").click();
  await expect(panel).toHaveCount(0);
  await expect(input).toBeFocused();
  await upload("new.ics");
  await expect(panel).toContainText("새 파일 일정");
  expect(state.calls.some(call => call.path.endsWith("/import/confirm"))).toBe(false);
});

async function holdImport(page, state) {
  let release;
  state.icsConfirmGate = new Promise(resolve => { release = resolve; });
  await page.locator("[data-ics-file]").setInputFiles({ name: "private.ics", mimeType: "text/calendar", buffer: Buffer.from("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n") });
  await page.locator("[data-ics-confirm]").click();
  await expect.poll(() => state.calls.some(call => call.path.endsWith("/import/confirm"))).toBe(true);
  return async () => {
    const response = page.waitForResponse(res => res.url().endsWith("/import/confirm"));
    release();
    await (await response).finished();
  };
}

const importedMeeting = { id: importFixture().events[0].item_id, title: "가져온 회의", source: "ics", status: "confirmed", start_at: "2030-06-02T09:00:00Z" };

test("iCalendar import refreshes both the active filter and the default list after clearing it", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const form = page.locator("[data-period-form]");
  await form.locator("[name=from]").fill("2030-06-02");
  await form.locator("[name=to]").fill("2030-06-03");
  await form.locator("[name=q]").fill("회의");
  await form.getByLabel("일정 출처").selectOption("ics");
  const picker = await page.locator("[data-ics-file]").elementHandle();
  await form.locator("[type=submit]").click();
  await expect(page.locator("[data-clear-period]")).toBeVisible();
  await expect(page.locator("[data-ics-export]")).toBeEnabled();
  expect(await picker.evaluate(input => input.isConnected)).toBe(true);
  const finish = await holdImport(page, state);
  state.schedules.push(importedMeeting, { ...importedMeeting, id: "other", title: "직접 입력", source: "manual" });
  await finish();
  const table = page.locator(".schedule-browser tbody");
  await expect(table).toContainText(importedMeeting.title);
  await expect(table).not.toContainText("직접 입력");
  await expect(form.locator("[name=q]")).toHaveValue("회의");
  await expect(form.getByLabel("일정 출처")).toHaveValue("ics");
  await page.locator("[data-clear-period]").click();
  await expect(table).toContainText(importedMeeting.title);
  await expect(table).toContainText("직접 입력");
});

test("iCalendar import completed on the dashboard refreshes the list and week review", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const finish = await holdImport(page, state);
  await navigate(page, "dashboard");
  await expect(page.locator(".week-review [data-find-time]")).toBeVisible();
  const weeks = () => state.calls.filter(call => call.path.endsWith("/week-review")).length;
  const before = weeks();
  state.schedules.push(importedMeeting);
  await finish();
  await expect(page.locator(".schedule-list")).toContainText(importedMeeting.title);
  await expect.poll(weeks).toBe(before + 1);
});

test("iCalendar import cannot refresh a different account after a late confirmation", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const finish = await holdImport(page, state);
  await logoutFromMenu(page);
  await login(page, "second@example.test");
  await navigate(page, "schedules");
  await expect(page.locator("[data-ics-file]")).toBeEnabled();
  const lists = () => state.calls.filter(call => call.path === "/v1/core/schedules").length;
  const before = lists();
  await finish();
  await expect(page.locator("[data-view]")).not.toContainText("가져오기를 완료");
  await expect(page.locator("[data-ics-confirm]")).toHaveCount(0);
  expect(lists()).toBe(before);
});

test("iCalendar import rejects incomplete responses and retries uncertain writes without changing the selection", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const input = page.locator("[data-ics-file]");
  const file = { name: "events.ics", mimeType: "text/calendar", buffer: Buffer.from("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n") };
  state.icsPreview = importFixture();
  delete state.icsPreview.events[0].possible_duplicates;
  await input.setInputFiles(file);
  await expect(page.getByRole("alert")).toContainText("미리보기를 불러오지 못했습니다.");
  await expect(page.locator("[data-ics-confirm]")).toHaveCount(0);
  state.icsPreview = importFixture();
  state.icsResult = { schedules: [{}] };
  await input.setInputFiles(file);
  await page.locator("[data-ics-confirm]").click();
  await expect(page.getByRole("alert")).toContainText("저장 결과를 확인할 수 없습니다");
  await expect(input).toBeDisabled();
  await expect(page.locator("[data-ics-item]").first()).toBeDisabled();
  const other = "024fdd04-a41f-4c12-b1c6-8a63eb06286b";
  state.icsResult = { schedules: [{ id: importFixture().events[0].item_id, ID: other }] };
  await page.getByRole("button", { name: "같은 선택으로 다시 시도" }).click();
  await expect(page.getByRole("alert")).toContainText("저장 결과를 확인할 수 없습니다");
  // A rolling release can return the legacy Go field names on a replay.
  state.icsResult = { schedules: [{ ID: other }] };
  await page.getByRole("button", { name: "같은 선택으로 다시 시도" }).click();
  await expect(page.locator("[data-view]")).toContainText("가져오기를 완료");
  const requests = state.calls.filter(call => call.path.endsWith("/import/confirm"));
  expect(requests).toHaveLength(3);
  expect(requests[2].headers["idempotency-key"]).toBe(requests[0].headers["idempotency-key"]);
  expect(requests[1].headers["idempotency-key"]).toBe(requests[0].headers["idempotency-key"]);
  await expect(input).toBeEnabled();
});

test("iCalendar import explains expired previews and keeps failed confirmation retryable", async ({ page }) => {
  const state = await mockApi(page);
  state.icsPreviewStatus = 410;
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const file = { name: "events.ics", mimeType: "text/calendar", buffer: Buffer.from("BEGIN:VCALENDAR\\r\\nEND:VCALENDAR\\r\\n") };
  await page.locator("[data-ics-file]").setInputFiles(file);
  const alert = page.locator("[role=alert]");
  await expect(alert).toContainText("\uBBF8\uB9AC\uBCF4\uAE30\uAC00 \uB9CC\uB8CC\uB418\uC5C8\uAC70\uB098");
  state.icsPreviewStatus = 201;
  await page.locator("[data-ics-file]").setInputFiles(file);
  await expect(page.locator("[data-ics-confirm]")).toBeVisible();
  state.icsConfirmStatus = 409;
  await page.locator("[data-ics-item]").nth(1).check();
  await page.locator("[data-ics-confirm]").click();
  await expect(alert).toContainText("\uC120\uD0DD\uD55C \uC77C\uC815");
  await expect(page.locator("[data-ics-confirm]")).toBeVisible();
  await page.locator("[data-ics-confirm]").click();
  await expect.poll(() => state.calls.filter(call => call.path.endsWith("/import/confirm")).length).toBe(2);
  const requests = state.calls.filter((call) => call.path.endsWith("/import/confirm"));
  expect(requests[0].body.item_ids).toHaveLength(2);
  expect(requests[1].body).toEqual(requests[0].body);
  expect(requests).toHaveLength(2);
  expect(requests[0].headers["idempotency-key"]).toBe(requests[1].headers["idempotency-key"]);
});

test("notification history failure does not disable channels and upcoming range is bounded", async ({ page }) => {
  const state = await mockApi(page);
  state.notificationHistoryStatus = 503;
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  await expect(page.locator("[data-connect-telegram]")).toBeEnabled();
  await expect(page.locator("[data-view]")).toContainText("알림 기록 일부를 확인할 수 없습니다");
  await page.locator('[data-history-window="upcoming"]').click();
  await expect(page.locator("[data-history-results]")).toContainText("예정된 알림이 없습니다");
  const request = state.calls.filter((call) => call.path === "/v1/notify/notifications").at(-1);
  expect(Object.fromEntries(new URLSearchParams(request.query))).toEqual({ view: "upcoming", days: "30", limit: "100" });
  expect(request.headers.authorization).toBe("Bearer test-access");
  await expect(page.locator("[data-connect-telegram]")).toBeEnabled();
});

test("planning defaults follow the account while chosen date and time zone stay local", async ({ page }) => {
  const state = await mockApi(page);
  state.planning = { start_time: "11:00", end_time: "16:00", duration_minutes: 35 };
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const panel = page.locator(".availability");
  const input = (name) => panel.locator('[name="' + name + '"]');
  const writes = () => state.calls.filter((c) => c.path === "/v1/auth/account/planning" && c.method === "PUT");
  await panel.locator("summary").click();
  await expect(panel.locator("[data-plan-summary]")).toHaveText("매일 · 11:00 – 16:00 · 35분");
  await expect(input("duration_minutes")).toHaveValue("35");
  await input("date").fill("2031-05-12");
  await input("timezone").fill("Europe/London");
  await input("start_time").fill("10:30");
  await input("end_time").fill("11:00");
  await panel.locator("[data-plan-toggle]").click();
  await panel.locator("[data-plan-save]").click();
  await expect(panel.locator("[data-plan-feedback]")).toContainText("조회 구간 안에");
  expect(writes()).toHaveLength(0);
  await input("duration_minutes").fill("25");
  const days = panel.locator(".planning-days button");
  await expect(days).toHaveCount(7);
  await panel.locator('[data-days="6,7"]').click();
  await days.nth(5).click();
  await days.nth(6).press("Space");
  await panel.locator("[data-plan-save]").click();
  await expect(panel.locator("[data-plan-feedback]")).toContainText("요일을 하나 이상");
  await expect(days.first()).toBeFocused();
  expect(writes()).toHaveLength(0);
  await panel.locator('[data-days="1,2,3,4,5"]').click();
  for (const invalid of ["", "-1", "121", "0.5"]) {
    await input("buffer_minutes").fill(invalid);
    await panel.locator("[data-plan-save]").click();
    await expect(panel.locator("[data-plan-feedback]")).toContainText("일정 간격은");
    expect(writes()).toHaveLength(0);
  }
  await input("buffer_minutes").fill("15");
  await panel.locator("[data-plan-save]").click();
  await expect(panel.locator("[data-plan-feedback]")).toContainText("계정에 저장");
  expect(writes().map((c) => c.body)).toEqual([{ start_time: "10:30", end_time: "11:00", duration_minutes: 25,
    weekdays: [1, 2, 3, 4, 5], buffer_minutes: 15 }]);
  expect(writes()[0].headers.authorization).toBe("Bearer test-access");
  await expect(input("date")).toHaveValue("2031-05-12");
  await expect(input("timezone")).toHaveValue("Europe/London");
  await noPageOverflow(page);
  await navigate(page, "settings");
  await navigate(page, "schedules");
  await panel.locator("summary").click();
  await expect(input("duration_minutes")).toHaveValue("25");
  await panel.locator("[data-plan-toggle]").click();
  await expect(panel.locator("[data-plan-summary]")).toHaveText("평일 · 10:30 – 11:00 · 25분 · 간격 15분");
  await expect(input("buffer_minutes")).toHaveValue("15");
  await expect(days.last()).toHaveAttribute("aria-pressed", "false");
  page.once("dialog", (dialog) => dialog.dismiss());
  await panel.locator("[data-plan-reset]").click();
  expect(writes()).toHaveLength(1);
  page.once("dialog", (dialog) => dialog.accept());
  await panel.locator("[data-plan-reset]").click();
  await expect(panel.locator("[data-plan-feedback]")).toContainText("초기화했습니다");
  expect(writes()[1].body).toEqual({ reset: true });
  await expect(panel.locator('.planning-days [aria-pressed="true"]')).toHaveCount(7);
  await expect(input("duration_minutes")).toHaveValue("25");
  await expect(input("buffer_minutes")).toHaveValue("15");
  await panel.locator("[data-plan-apply]").click();
  await expect(input("buffer_minutes")).toHaveValue("0");
  await expect(input("duration_minutes")).toHaveValue("60");
  await expect(input("start_time")).toHaveValue("09:00");
  expect(state.schedules).toHaveLength(0);
});

test("planning protects drafts and resets against changes on another device", async ({ page }) => {
  const state = await mockApi(page);
  state.planningVersion = "a".repeat(64);
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const panel = page.locator(".availability");
  await panel.locator("summary").first().click();
  await panel.locator("[data-plan-toggle]").click();
  await expect(panel.locator("[data-plan-summary]")).toContainText("60분");
  const duration = panel.locator("[name=duration_minutes]");
  const feedback = panel.locator("[data-plan-feedback]");
  const writes = () => state.calls.filter((c) => c.path.endsWith("/account/planning") && c.method === "PUT");
  await panel.locator("[name=start_time]").fill("10:00");
  await duration.fill("40");
  await panel.locator('[data-days="6,7"]').click();
  state.planningVersion = "b".repeat(64);
  state.planning = { start_time: "11:30", end_time: "13:00", duration_minutes: 45, weekdays: [2] };
  await panel.locator("[data-plan-save]").click();
  await expect(feedback).toContainText("다른 곳에서 기본 시간이 변경");
  expect(writes()[0].body.if_version).toBe("a".repeat(64));
  await expect(panel.locator("[data-plan-save]")).toBeDisabled();
  await expect(panel.locator("[data-plan-reset]")).toBeDisabled();
  await panel.locator("[data-plan-apply]").click();
  await expect(panel.locator("[data-plan-summary]")).toContainText("11:30 – 13:00");
  await expect(duration).toHaveValue("40");
  await expect(panel.locator('.planning-days [aria-pressed="true"]')).toHaveCount(2);
  expect(writes()).toHaveLength(1);
  await panel.locator("[data-plan-save]").click();
  await expect(feedback).toContainText("계정에 저장");
  expect(writes()[1].body.if_version).toBe("b".repeat(64));
  expect(state.planning.weekdays).toEqual([6, 7]);
  state.planningVersion = "d".repeat(64);
  page.once("dialog", (dialog) => dialog.accept());
  await panel.locator("[data-plan-reset]").click();
  await expect(feedback).toContainText("저장하지 않았습니다");
  expect(writes()[2].body).toEqual({ reset: true, if_version: "c".repeat(64) });
  await expect(duration).toHaveValue("40");
  await noPageOverflow(page);
});

test("a slow or unavailable planning profile cannot overwrite edited search fields", async ({ page }) => {
  const state = await mockApi(page);
  let release;
  state.planningGate = new Promise((resolve) => { release = resolve; });
  state.planning = { start_time: "07:00", end_time: "12:00", duration_minutes: 30 };
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const panel = page.locator(".availability");
  await panel.locator("summary").click();
  await expect(panel.locator("[data-plan-feedback]")).toContainText("불러오는 중");
  const duration = panel.locator("[name=duration_minutes]");
  await duration.fill("90");
  release();
  await expect(panel.locator("[data-plan-summary]")).toContainText("30분");
  await expect(duration).toHaveValue("90");
  await panel.locator("[data-plan-toggle]").click();
  state.planningStatus = 503;
  await panel.locator("[data-plan-save]").click();
  await expect(panel.locator("[data-plan-feedback]")).toContainText("저장 결과");
  await expect(duration).toHaveValue("90");
  await expect(panel.locator("button[type=submit]")).toBeEnabled();
  state.planningStatus = null;
  await panel.locator("[data-plan-apply]").click();
  await expect(panel.locator("[data-plan-summary]")).toContainText("30분");
  await expect(duration).toHaveValue("90");
});

test("unavailable reminder channels and missing consent remain separate from quiet hours", async ({ page }) => {
  const state = await mockApi(page);
  const ids = ["001", "002", "003"].map((n) => previewDispatch.slice(0, -3) + n);
  state.upcomingPayload = reminderPreview(["not_connected", "no_consent", "channel_unavailable"].map((delivery_hint, i) => ({
    id: ids[i], dispatch_id: ids[i], delivery_hint, quiet_hours_match: i === 0, channel: i === 2 ? "email" : "telegram",
  })));
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  await page.locator('[data-history-window="upcoming"]').click();
  const rows = page.locator("[data-history-results] .upcoming-list li");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Telegram · 채널 연결 필요 · 방해 금지 시간");
  await expect(rows.nth(1)).toContainText("수신 동의 필요");
  await expect(rows.nth(2)).toContainText("이메일 · 채널 비활성");
  await expect(page.locator("[data-history-results]")).not.toContainText("발송 접수");
  await noPageOverflow(page);
});

test("session labels support Unicode, safe display, cancellation and explicit removal", async ({ page }) => {
  const state = await mockApi(page);
  state.sessions[0].is_current = true;
  state.sessions.push({ ...state.sessions[0], is_current: false, family_id: "session-b", label: "집 PC" });
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  const row = page.locator(".session-list li").first();
  const button = row.locator("[data-session-label]");
  const dialog = page.getByRole("dialog", { name: "로그인 세션 별명" });
  const input = dialog.getByRole("textbox", { name: "별명" });
  const patches = () => state.calls.filter((call) => call.method === "PATCH" && call.path.includes("/sessions/"));
  await expect(button).toHaveText("별명 추가");
  await button.press("Enter");
  await expect(input).toBeFocused();
  for (const bad of ["    ", "😀".repeat(41), "A\u202E B"]) {
    await input.fill(bad);
    await input.press("Enter");
    await expect(dialog.getByRole("alert")).toBeVisible();
  }
  expect(patches()).toHaveLength(0);
  const label = '<img src="bad"> 회사 💻';
  await input.fill("  " + label + "  ");
  await input.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(row).toContainText(label);
  await expect(row.locator("img")).toHaveCount(0);
  await expect(row).toContainText("현재 세션");
  await expect(row.locator("[data-revoke-session]")).toHaveCount(0);
  await expect(button).toBeFocused();
  expect(patches().map((call) => call.body)).toEqual([{ label }]);
  await page.locator("[data-refresh-sessions]").click();
  await expect(button).toHaveText("별명 수정");
  await button.click();
  await expect(input).toHaveValue(label);
  await input.fill("저장하지 않음");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(patches()).toHaveLength(1);
  await button.click();
  await dialog.locator("[data-clear-label]").click();
  await expect(button).toHaveText("별명 추가");
  expect(patches()[1].body).toEqual({ label: null });
  await expect(page.locator(".session-list li").last()).toContainText("집 PC");
  await noPageOverflow(page);
});

test("session label errors preserve input and prevent duplicate writes", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  await page.locator("[data-session-label]").click();
  const input = page.locator("[data-label-form] [name=label]");
  await input.fill("내 폰");
  let release;
  state.labelStatus = 503;
  state.labelGate = new Promise((resolve) => { release = resolve; });
  await input.press("Enter");
  await expect(input).toBeDisabled();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(input).toBeVisible();
  release();
  await expect(page.locator("[data-label-form] [role=alert]")).toContainText("저장 결과");
  await expect(input).toHaveValue("내 폰");
  expect(state.calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  state.sessions = [];
  state.labelStatus = 404;
  await input.press("Enter");
  await expect(page.locator("[data-label-form]")).toHaveCount(0);
  await expect(page.locator(".session-list")).toContainText("활성 세션이 없습니다");
});

test("upcoming preview uses account time, marks quiet hours and opens the right schedule", async ({ page }) => {
  const state = await mockApi(page);
  const second = "12345678-1234-4567-890a-123456789222";
  state.schedules = [{ id: previewSchedule, status: "confirmed", title: "밤에 하는 회의", start_at: "2030-06-01T14:10:00Z" }];
  state.upcomingPayload = reminderPreview([{}, {
    id: second, dispatch_id: second, quiet_hours_match: false, delivery_hint: "eligible", scheduled_at: "2030-06-02T00:00:00.000Z",
  }]);
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  const upcoming = page.locator('[data-history-window="upcoming"]');
  const content = page.locator("[data-history-results]");
  await expect(page.locator("[data-session-label]")).toBeVisible();
  await expect(content).toContainText("최근 알림 이력이 없습니다.");
  await page.locator("[data-notification-prefs] [name=quiet_start]").fill("22:00");
  await upcoming.click();
  await expect(upcoming).toHaveAttribute("aria-pressed", "true");
  await expect(content).toContainText("예정 알림 2건 · 방해 금지 1건");
  await expect(content).toContainText("Asia/Seoul");
  await expect(content.locator("li").first()).toContainText("방해 금지로 건너뛸 예정");
  await expect(content.locator("li").first()).toContainText("오후 11:00");
  await expect(content.locator("li").last()).toContainText("방해 금지 시간 외");
  await expect(content.locator("li").last()).toContainText("Telegram · 현재 설정에서 발송 가능");
  await expect(page.locator("[name=quiet_start]")).toHaveValue("22:00");
  await noPageOverflow(page);
  await content.locator("[data-detail-id]").first().click();
  await expect(page.locator("dialog h2")).toHaveText("밤에 하는 회의");
  const section = page.locator("[data-schedule-upcoming]");
  await section.getByRole("button").click();
  await expect(section).toContainText("확인할 수 없습니다");
  await expect(section).not.toContainText("방해 금지로 건너뛸 예정");
  state.upcomingPayload = reminderPreview([{}], { schedule_id: previewSchedule });
  await section.getByRole("button").click();
  await expect(section).toContainText("방해 금지로 건너뛸 예정");
  const request = state.calls.filter((call) => call.path === "/v1/notify/notifications").at(-1);
  expect(new URLSearchParams(request.query).get("schedule_id")).toBe(previewSchedule);
  expect(state.calls.filter((call) => call.path.startsWith("/v1/notify") && call.method !== "GET")).toHaveLength(0);
  await page.keyboard.press("Escape");
  await noPageOverflow(page);
});

function previewPage(first, count, cursor, scope = {}) {
  return reminderPreview(Array.from({ length: count }, (_, i) => {
    const id = "12345678-1234-4567-890a-" + String(first + i).padStart(12, "0");
    return { id, dispatch_id: id };
  }), { has_more: Boolean(cursor), next_cursor: cursor, ...scope });
}

function recentPage(first, count, cursor, scope = {}) {
  return {
    view: "recent", from: "2030-05-02T00:00:00.000Z", to: "2030-06-01T00:00:00.000Z",
    timezone: "Asia/Seoul", has_more: Boolean(cursor), next_cursor: cursor, ...scope,
    notifications: Array.from({ length: count }, (_, i) => {
      const id = "12345678-1234-4567-890a-" + String(first - i).padStart(12, "0");
      return { id, dispatch_id: id, schedule_id: previewSchedule, is_test: false, attempt_count: 2,
        scheduled_at: "2030-05-31T15:00:00.000Z", created_at: "2030-05-30T13:00:00.000Z",
        status: "skipped", reason_code: "do_not_disturb", channel: "telegram" };
    }),
  };
}

test("recent history pages keep the original scope and let users retry or restart", async ({ page }, testInfo) => {
  const state = await mockApi(page);
  const first = "d".repeat(86), second = "e".repeat(86);
  state.recentPayload = recentPage(201, 100, first);
  const latest = () => Object.fromEntries(new URLSearchParams(
    state.calls.filter(call => call.path === "/v1/notify/notifications").at(-1).query));
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  const content = page.locator("[data-history-results]");
  const next = content.locator("[data-page-action=next]");
  await expect(content).toContainText("1페이지 · 알림 기록 100건");
  await expect(content).toContainText("시도 2회 · 방해 금지 시간");
  await expect(content.locator(".recent-list li")).toHaveCount(100);
  await expect(content.locator("time").first()).toContainText("6월 1일");
  expect(latest()).toEqual({ view: "recent", days: "30", limit: "100" });
  expect(await content.innerHTML()).not.toContain(first);
  await noPageOverflow(page);
  await content.screenshot({ path: testInfo.outputPath("recent.png"), animations: "disabled" });
  state.recentPayload = recentPage(102, 1, null);
  await next.click();
  await expect(content).toContainText("현재 목록은 유지됩니다");
  await expect(content.locator("li")).toHaveCount(100);
  expect(latest().cursor).toBe(first);
  state.recentPayload = recentPage(101, 100, second);
  await next.click();
  await expect(content).toContainText("2페이지 · 알림 기록 100건");
  await expect(content.locator(".recent-overview")).toBeFocused();
  state.recentPayload = recentPage(1, 1, null);
  const testRow = state.recentPayload.notifications[0];
  Object.assign(testRow, { is_test: true, scheduled_at: null, status: "sent", reason_code: null });
  delete testRow.schedule_id;
  await next.click();
  await expect(content).toContainText("3페이지 · 알림 기록 1건");
  await expect(content).toContainText("테스트 Telegram · 발송 접수");
  await expect(content.locator("[data-detail-id]")).toHaveCount(0);
  expect(latest().cursor).toBe(second);
  state.recentPayload = recentPage(101, 100, second);
  await content.locator("[data-page-action=back]").click();
  await expect(content).toContainText("2페이지 · 알림 기록 100건");
  expect(latest().cursor).toBe(first);
  state.notificationHistoryStatus = 400;
  await next.click();
  await expect(content).toContainText("조회 시간이 만료됐습니다");
  state.notificationHistoryStatus = 200;
  state.recentPayload = recentPage(0, 0, null);
  await content.locator("[data-page-action=first]").click();
  await expect(content).toContainText("최근 알림 이력이 없습니다.");
  expect(latest().cursor).toBeUndefined();
});

test("recent history detail pages enforce the schedule and discard delayed responses after logout", async ({ page }) => {
  const state = await mockApi(page);
  const cursor = "f".repeat(86);
  const scope = { schedule_id: previewSchedule };
  state.schedules = [{ id: previewSchedule, title: "알림 기록 확인", status: "confirmed", start_at: "2030-05-31T15:30:00Z" }];
  state.recentPayload = recentPage(101, 100, cursor);
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  const content = page.locator("[data-history-results]");
  await content.locator("[data-detail-id]").first().click();
  const history = page.locator("[data-schedule-history]");
  state.recentPayload = recentPage(101, 100, cursor, scope);
  await history.getByRole("button", { name: "알림 기록 조회" }).click();
  await expect(history).toContainText("1페이지 · 알림 기록 100건");
  await expect(history.locator("[data-detail-id]")).toHaveCount(0);
  const next = history.locator("[data-page-action=next]");
  state.recentPayload = recentPage(1, 1, null);
  await next.click();
  await expect(history).toContainText("현재 목록은 유지됩니다");
  state.recentPayload = recentPage(1, 1, null, scope);
  await next.click();
  await expect(history).toContainText("2페이지 · 알림 기록 1건");
  const last = state.calls.filter(call => call.path === "/v1/notify/notifications").at(-1);
  expect(Object.fromEntries(new URLSearchParams(last.query))).toEqual({ ...scope, view: "recent", days: "30", limit: "100", cursor });
  await noPageOverflow(page);
  await page.keyboard.press("Escape");
  let release;
  state.recentGate = new Promise(resolve => { release = resolve; });
  state.recentPayload = recentPage(1, 1, null);
  const delayed = page.waitForRequest(req => req.url().includes("cursor=" + cursor));
  await content.locator("[data-page-action=next]").click();
  await delayed;
  const logout = page.locator("[data-logout]");
  if (!(await logout.isVisible())) await page.locator("button[data-menu-toggle]").first().click();
  await logout.click();
  await expect(page.locator("[data-login-form]")).toBeVisible();
  state.recentGate = null;
  state.recentPayload = recentPage(0, 0, null);
  await login(page, "different@example.test");
  await navigate(page, "settings");
  await expect(content).toContainText("최근 알림 이력이 없습니다.");
  const response = page.waitForResponse(res => res.url().includes("cursor=" + cursor));
  release();
  await response;
  await expect(content).toContainText("최근 알림 이력이 없습니다.");
  await expect(content.locator(".recent-list")).toHaveCount(0);
});

test("upcoming pages navigate equal times, reject stale boundaries and recover from an expired cursor", async ({ page }) => {
  const state = await mockApi(page);
  const first = "a".repeat(86);
  const second = "b".repeat(86);
  state.upcomingPayload = previewPage(1, 100, first);
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  const content = page.locator("[data-history-results]");
  const nav = content.locator("[data-preview-pages]");
  const next = nav.locator("[data-page-action=next]");
  const again = nav.locator("[data-page-action=first]");
  const latest = () => Object.fromEntries(new URLSearchParams(
    state.calls.filter((call) => call.path === "/v1/notify/notifications").at(-1).query));
  await expect(content).toContainText("최근 알림 이력이 없습니다.");
  await page.locator('[data-history-window="upcoming"]').click();
  await expect(content).toContainText("1페이지 · 예정 알림 100건");
  await expect(content.locator("li")).toHaveCount(100);
  expect(await content.innerHTML()).not.toContain(first);
  await expect(again).toBeHidden();
  await noPageOverflow(page);
  for (const rejected of [
    previewPage(100, 2, null),
    previewPage(101, 100, first),
    previewPage(101, 2, null, { timezone: "America/New_York" }),
    previewPage(101, 2, null, { from: "2030-06-02T00:00:00.000Z", to: "2030-07-02T00:00:00.000Z" }),
  ]) {
    state.upcomingPayload = rejected;
    const arrived = page.waitForResponse((resp) => resp.url().includes("cursor="));
    await next.click();
    await arrived;
    await expect(nav).toContainText("현재 목록은 유지");
    await expect(content).toContainText("1페이지 · 예정 알림 100건");
    expect(latest()).toEqual({ view: "upcoming", days: "30", limit: "100", cursor: first });
  }
  state.upcomingPayload = previewPage(101, 100, second);
  await next.click();
  await expect(content).toContainText("2페이지 · 예정 알림 100건");
  await expect(content.locator(".upcoming-overview")).toBeFocused();
  state.upcomingPayload = previewPage(201, 1, null);
  await next.click();
  await expect(content).toContainText("3페이지 · 예정 알림 1건");
  expect(latest().cursor).toEqual(second);
  await expect(next).toHaveCount(0);
  await expect(again).toBeVisible();
  state.upcomingPayload = previewPage(101, 100, second);
  await nav.locator("[data-page-action=back]").click();
  await expect(content).toContainText("2페이지 · 예정 알림 100건");
  expect(latest().cursor).toEqual(first);
  state.upcomingStatus = 400;
  await next.click();
  await expect(nav).toContainText("조회 시간이 만료");
  await expect(content.locator("li")).toHaveCount(100);
  state.upcomingStatus = null;
  state.upcomingPayload = reminderPreview([]);
  await again.click();
  await expect(content).toContainText("예정된 알림이 없습니다");
  expect(latest().cursor).toBeUndefined();
  await noPageOverflow(page);
});

test("upcoming pages retain schedule scope and ignore a delayed page after switching tabs", async ({ page }) => {
  const state = await mockApi(page);
  const cursor = "c".repeat(86);
  const scope = { schedule_id: previewSchedule };
  state.schedules = [{ id: previewSchedule, status: "confirmed", title: "발표", start_at: "2030-06-01T14:10:00Z" }];
  state.upcomingPayload = previewPage(1, 100, cursor);
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  const content = page.locator("[data-history-results]");
  await expect(content).toContainText("최근 알림 이력이 없습니다.");
  await page.locator('[data-history-window="upcoming"]').click();
  await content.locator("[data-detail-id]").first().click();
  const section = page.locator("[data-schedule-upcoming]");
  state.upcomingPayload = previewPage(1, 100, cursor, scope);
  await section.getByRole("button").first().click();
  await expect(section).toContainText("1페이지 · 예정 알림 100건");
  state.upcomingPayload = previewPage(101, 1, null);
  await section.locator("[data-page-action=next]").click();
  await expect(section).toContainText("현재 목록은 유지");
  state.upcomingPayload = previewPage(101, 1, null, scope);
  await section.locator("[data-page-action=next]").click();
  await expect(section).toContainText("2페이지 · 예정 알림 1건");
  const request = state.calls.filter((call) => call.path === "/v1/notify/notifications").at(-1);
  expect(Object.fromEntries(new URLSearchParams(request.query))).toEqual({
    view: "upcoming", days: "30", limit: "100", cursor, ...scope,
  });
  await noPageOverflow(page);
  await page.keyboard.press("Escape");
  let release;
  state.upcomingGate = new Promise((resolve) => { release = resolve; });
  state.upcomingPayload = previewPage(101, 1, null);
  await content.locator("[data-page-action=next]").click();
  await expect(content.locator("[data-page-action=next]")).toBeDisabled();
  await page.locator('[data-history-window="recent"]').click();
  await expect(content).toContainText("최근 알림 이력이 없습니다.");
  const arrived = page.waitForResponse((resp) => resp.url().includes("cursor="));
  release();
  await arrived;
  await expect(content).toContainText("최근 알림 이력이 없습니다.");
  await expect(content.locator("[data-preview-pages]")).toHaveCount(0);
});

test("upcoming failure, old responses and a delayed preview cannot replace recent history", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  const upcoming = page.locator('[data-history-window="upcoming"]');
  const content = page.locator("[data-history-results]");
  await expect(content).toContainText("최근 알림 이력이 없습니다.");
  state.upcomingPayload = { notifications: [] };
  await upcoming.click();
  await expect(content).toContainText("예정 알림을 확인할 수 없습니다");
  state.upcomingPayload = reminderPreview([{}]);
  let release;
  state.upcomingGate = new Promise((resolve) => { release = resolve; });
  await upcoming.click();
  await expect(content.locator('[role="alert"]')).toHaveCount(0);
  state.legacyHistory = true;
  state.historyPayload = { notifications: [{ channel: "telegram", status: "sent", scheduled_at: "2030-05-31T09:00:00Z" }] };
  await page.locator('[data-history-window="recent"]').click();
  await expect(content).toContainText("발송 접수");
  const response = page.waitForResponse((response) => response.url().includes("view=upcoming"));
  release();
  await response;
  await expect(content).toContainText("발송 접수");
  await expect(content).not.toContainText("건너뛸 예정");
  state.upcomingStatus = 503;
  await upcoming.click();
  await expect(content).toContainText("예정 알림을 확인할 수 없습니다");
  await expect(page.locator("[data-connect-telegram]")).toBeEnabled();
});

test("iCalendar export requests current bounded window and downloads calendar data", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const downloadPromise = page.waitForEvent("download");
  await page.locator("[data-ics-export]").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^schedules-2030-06-01-2030-08-30\.ics$/);
  const request = state.calls.find((call) => call.path === "/v1/core/schedules.ics");
  expect(request.headers.accept).toBe("text/calendar");
  const range = new URLSearchParams(request.query);
  expect(new Date(range.get("to")).getTime() - new Date(range.get("from")).getTime()).toBe(90 * 86400000);
});

test("core schedule actions work by keyboard and detail returns focus", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  const loginForm = page.locator("[data-login-form]");
  await loginForm.getByLabel("이메일").fill("browser@example.test");
  await loginForm.getByLabel("비밀번호").fill("Test-password-123!");
  await loginForm.locator("button[type=submit]").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  await navigate(page, "create");
  const form = page.locator("[data-schedule-form]");
  await form.getByLabel("제목").fill("키보드 일정");
  await form.locator('[name="start_at"]').fill("2030-06-15T14:30");
  await form.locator("button[type=submit]").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-view]")).toContainText("키보드 일정");
  const detail = page.locator("[data-detail-id]");
  await detail.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("dialog")).toBeVisible();
  expect(await page.evaluate(() => document.querySelector("dialog").contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(detail).toBeFocused();
  await page.locator("[data-edit-id]").focus();
  await page.keyboard.press("Enter");
  await form.getByLabel("제목").fill("수정한 키보드 일정");
  await form.locator("button[type=submit]").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-view]")).toContainText("수정한 키보드 일정");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("[data-delete-id]").focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => state.schedules.length).toBe(0);
});

test("schedule edit preserves fields on failure and updates only after success", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "future", title: "프로젝트 회고", start_at: "2030-06-15T05:30:00Z", location: "회의실", description: "기존 메모", status: "confirmed", all_day: false, revision: 4 }];
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.getByRole("button", { name: "프로젝트 회고 일정 수정" }).click();
  const form = page.locator("[data-schedule-form]");
  await expect(form.locator("[name=title]")).toHaveValue("프로젝트 회고");
  await form.locator("[name=title]").fill("변경된 회고");
  await form.locator("[name=location]").fill("");
  state.updateStatus = 503;
  await form.locator("button[type=submit]").click();
  await expect(form.locator("[name=title]")).toHaveValue("변경된 회고");
  await expect(page.locator("[data-view]")).toContainText("저장하지 못");
  state.updateStatus = 200;
  await form.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/#schedules$/);
  await expect(page.locator("[data-view]")).toContainText("변경된 회고");
  const request = state.calls.findLast((call) => call.method === "PATCH");
  expect(request.path).toBe("/v1/core/schedules/future");
  expect(request.body).toMatchObject({ title: "변경된 회고", location: null, status: "confirmed" });
  expect(request.body).not.toHaveProperty("source");
  expect(request.body).toHaveProperty("all_day", false);
  const updates = state.calls.filter((call) => call.method === "PATCH");
  expect(updates[0].headers["idempotency-key"]).toBeTruthy();
  expect(updates[1].headers["idempotency-key"]).toBe(updates[0].headers["idempotency-key"]);
});

test("theme persists and mobile navigation closes on Escape and selection", async ({ page }, testInfo) => {
  await mockApi(page);
  await page.goto("/");
  await login(page);
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  await page.locator("[data-theme-toggle]").first().click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  if (testInfo.project.name === "mobile") {
    const menu = page.locator("button[data-menu-toggle]").first();
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await page.screenshot({ path: testInfo.outputPath("drawer-dark.png"), fullPage: true, animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeFocused();
    await navigate(page, "schedules");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
  }
  await noPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("dashboard-dark.png"), fullPage: true, animations: "disabled" });
});

test("display preferences persist and session controls call auth session APIs", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  await expect(page.locator("[data-revoke-session]")).toHaveCount(1);
  await page.locator('[data-pref="dateStyle"]').selectOption("year");
  await page.locator('[data-pref="hourCycle"]').selectOption("12");
  await page.locator('[data-pref="weekStart"]').selectOption("0");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("svc-web.display")))).toEqual({ dateStyle: "year", hourCycle: "12", weekStart: "0" });
  expect(state.calls.some((call) => call.path === "/v1/auth/sessions" && call.method === "GET" && call.headers.authorization === "Bearer test-access")).toBe(true);
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("[data-revoke-others]").click();
  expect(state.calls.some((call) => call.path === "/v1/auth/sessions/revoke-others" && call.method === "POST")).toBe(true);
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("[data-revoke-session]").click();
  await expect(page.locator("[data-revoke-session]")).toHaveCount(0);
  expect(state.calls.some((call) => call.path.endsWith("/sessions/session-a") && call.method === "DELETE")).toBe(true);
  await page.reload();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("svc-web.display")))).toEqual({ dateStyle: "year", hourCycle: "12", weekStart: "0" });
});

test("notification settings use explicit consent, quiet hours, and one deliberate test request", async ({ page }) => {
  const state = await mockApi(page);
  state.notifyChannels.push({ id: "channel-1", channel: "telegram", verified: true, consent: false, connected_at: "2030-06-01T00:00:00Z", masked_destination: "@sample" });
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  await page.locator('[data-consent-id="channel-1"]').click();
  await expect.poll(() => state.notifyChannels[0].consent).toBe(true);
  await expect(page.locator('[data-consent-id="channel-1"]')).toHaveText("알림 중지");
  await page.locator('[name="quiet_start"]').fill("22:00");
  await page.locator('[name="quiet_end"]').fill("07:00");
  await page.locator("[data-notification-prefs] button[type=submit]").click();
  await expect(page.locator("[data-toast]")).toHaveText("방해 금지 시간을 저장했습니다.");
  expect(state.calls.some((call) => call.path === "/v1/notify/preferences/notifications" && call.method === "PUT" && call.body.quiet_hours.start === "22:00")).toBe(true);
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('[data-test-channel="channel-1"]').click();
  await expect.poll(() => state.calls.some((call) => call.path === "/v1/notify/notifications/test" && call.method === "POST" && call.body.channel_id === "channel-1" && !!call.headers["idempotency-key"])).toBe(true);
});

test("account edits use the auth API and password changes require a fresh login", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  const accountForm = page.locator("[data-account-form]");
  await accountForm.locator('[name="display_name"]').fill("새 이름");
  await accountForm.locator("button[type=submit]").click();
  await expect(page.locator("[data-toast]")).toHaveText("계정 정보를 저장했습니다.");
  await expect.poll(() => state.account.display_name).toBe("새 이름");
  expect(state.calls.some((call) => call.path === "/v1/auth/account" && call.method === "PATCH" && call.body.display_name === "새 이름")).toBe(true);
  const passwordForm = page.locator("[data-password-form]");
  await passwordForm.locator('[name="current_password"]').fill("Current-password-123!");
  await passwordForm.locator('[name="new_password"]').fill("New-password-123!");
  await passwordForm.locator("button[type=submit]").click();
  await expect(page.locator("[data-auth-anonymous]")).toBeVisible();
  await expect(page.locator("[data-auth-message]")).toContainText("다시 로그인");
  expect(state.calls.some((call) => call.path === "/v1/auth/password/change" && call.method === "POST")).toBe(true);
});

test("late account, password, and session responses cannot overwrite a later login", async ({ page }) => {
  const state = await mockApi(page);
  const gate = () => { let release; const promise = new Promise((resolve) => { release = resolve; }); return { promise, release }; };
  const logoutCurrent = async () => { const button = page.locator("[data-logout]"); if (!(await button.isVisible())) await page.locator("button[data-menu-toggle]").first().click(); await button.click(); };
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");

  const accountGate = gate(); state.accountPatchGate = accountGate.promise;
  const accountForm = page.locator("[data-account-form]");
  await accountForm.locator('[name="display_name"]').fill("A의 늦은 응답");
  await accountForm.locator("button[type=submit]").click();
  await expect.poll(() => state.calls.some((call) => call.path === "/v1/auth/account" && call.method === "PATCH")).toBe(true);
  await logoutCurrent();
  await expect(page.locator("[data-auth-anonymous]")).toBeVisible();
  await login(page, "second@example.test");
  await navigate(page, "settings");
  await expect(page.locator('[data-account-form] [name="display_name"]')).toHaveValue("User B");
  accountGate.release();
  await page.waitForTimeout(50);
  await expect(page.locator('[data-account-form] [name="display_name"]')).toHaveValue("User B");

  const passwordGate = gate(); state.passwordChangeGate = passwordGate.promise;
  const passwordForm = page.locator("[data-password-form]");
  await passwordForm.locator('[name="current_password"]').fill("Current-password-123!");
  await passwordForm.locator('[name="new_password"]').fill("New-password-123!");
  await passwordForm.locator("button[type=submit]").click();
  await expect.poll(() => state.calls.some((call) => call.path === "/v1/auth/password/change")).toBe(true);
  await logoutCurrent();
  await expect(page.locator("[data-auth-anonymous]")).toBeVisible();
  await login(page);
  passwordGate.release();
  await page.waitForTimeout(50);
  await expect(page.locator("[data-authenticated]")).toBeVisible();

  const sessionGate = gate(); state.sessionDeleteGate = sessionGate.promise;
  await navigate(page, "settings");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("[data-revoke-session]").click();
  await expect.poll(() => state.calls.some((call) => call.path.endsWith("/sessions/session-a") && call.method === "DELETE")).toBe(true);
  await logoutCurrent();
  await expect(page.locator("[data-auth-anonymous]")).toBeVisible();
  await login(page, "second@example.test");
  sessionGate.release();
  await page.waitForTimeout(50);
  await expect(page.locator("[data-authenticated]")).toBeVisible();
});

test("leaving a changed schedule form asks before discarding it", async ({ page }) => {
  await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "create");
  await page.locator('[data-schedule-form] [name="title"]').fill("미저장 일정");
  page.once("dialog", (dialog) => dialog.dismiss());
  await navigate(page, "settings");
  await expect(page).toHaveURL(/#create$/);
  await expect(page.locator('[data-schedule-form] [name="title"]')).toHaveValue("미저장 일정");
  page.once("dialog", (dialog) => dialog.accept());
  await navigate(page, "settings");
  await expect(page).toHaveURL(/#settings$/);
});

test("AI candidates require confirmation and only failed saves retry with the same key", async ({ page }) => {
  const state = await mockApi(page);
  state.extractTruncated = true;
  state.extractCandidates = [
    { title: "First", start_at: "2030-06-15T05:30:00Z", end_at: null, all_day: false, location: null, description: "", confidence: 0.9 },
    { title: "Second", start_at: null, end_at: null, all_day: false, location: null, description: "", confidence: 0.4, needs_confirmation: true, issues: ["missing_start_at"] },
  ];
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  const form = page.locator("[data-extract-form]");
  await form.locator("[name=text]").fill("First tomorrow; Second next week");
  await form.locator("[name=api_key]").fill("private-test-key");
  await form.locator("button[type=submit]").click();
  await expect.poll(() => state.calls.some((call) => call.path.endsWith("/extract"))).toBe(true);
    await expect(page.locator("[data-candidate]")).toHaveCount(2);
  await expect(page.locator("[data-candidates-form]")).toContainText("일부만 추출됐습니다");
  await noPageOverflow(page);
  expect(state.schedules).toHaveLength(0);
  const extract = state.calls.find((call) => call.path.endsWith("/extract"));
  expect(extract.body).toMatchObject({ text: "First tomorrow; Second next week", timezone: expect.any(String), now: expect.any(String) });
  expect(extract.headers["x-gemini-key"]).toBe("private-test-key");
  const second = page.locator('[data-candidate="1"]');
  await expect(second).toContainText("확인 필요");
  state.failTitle = "Second";
  await page.locator("[data-candidates-form] button[type=submit]").click();
  expect(state.schedules).toHaveLength(0); // unresolved candidate blocks the batch
  await second.locator("[name=selected]").uncheck();
  await page.locator("[data-candidates-form] button[type=submit]").click();
  await expect(page.locator('[data-candidate="0"]')).toContainText("저장됨");
  expect(state.schedules).toHaveLength(1); // excluded incomplete candidate does not block
  await second.locator("[name=selected]").check();
  await second.locator("[name=start_at]").fill("2030-06-16T14:30");
  await second.locator("[name=confirmed]").check();
  await page.locator("[data-candidates-form] button[type=submit]").click();
  await expect(page.locator('[data-candidate="1"]')).toContainText("저장 실패");
  expect(state.schedules).toHaveLength(1);
  const firstSave = state.calls.filter((call) => call.method === "POST" && call.path === "/v1/core/schedules");
  expect(firstSave.map((call) => call.body.source)).toEqual(["ai", "ai"]);
  expect(firstSave[0].headers["idempotency-key"]).not.toBe(firstSave[1].headers["idempotency-key"]);
  state.failTitle = null;
  await page.locator("[data-candidates-form] button[type=submit]").click();
  await expect(page.locator('[data-candidate="1"]')).toContainText("저장됨");
  expect(state.schedules).toHaveLength(2);
  const saves = state.calls.filter((call) => call.method === "POST" && call.path === "/v1/core/schedules");
  expect(saves.map((call) => call.body.title)).toEqual(["First", "Second", "Second"]);
  expect(saves[1].headers["idempotency-key"]).toBe(saves[2].headers["idempotency-key"]);
  expect(await page.evaluate(() => Object.keys(sessionStorage).some((key) => key.includes("gemini")))).toBe(false);
  await navigate(page, "schedules");
  await navigate(page, "extract");
  await expect(page.locator("[data-extract-form] [name=api_key]")).toHaveValue("");
});

test("AI rate limiting keeps the text and manual creation available", async ({ page }) => {
  const state = await mockApi(page);
  state.extractStatus = 429;
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  const form = page.locator("[data-extract-form]");
  await form.locator("[name=text]").fill("Tomorrow at 3 PM");
  await form.locator("button[type=submit]").click();
  await expect(form.locator("[name=text]")).toHaveValue("Tomorrow at 3 PM");
  await expect(form.locator("[role=alert]")).toContainText("사용량 제한");
  await expect(page.locator('[data-view] a[href="#create"]')).toBeVisible();
  expect(state.schedules).toHaveLength(0);
  await page.locator('[data-view] a[href="#create"]').click();
  await expect(page.locator("[data-schedule-form]")).toBeVisible();
});

test("AI upstream failure is distinguished from usage limits", async ({ page }) => {
  const state = await mockApi(page);
  state.extractStatus = 503;
  state.extractErrorCode = "ai_upstream_unavailable";
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  const form = page.locator("[data-extract-form]");
  await form.locator("[name=text]").fill("Tomorrow at 3 PM");
  await form.locator("button[type=submit]").click();
  await expect(form.locator("[name=text]")).toHaveValue("Tomorrow at 3 PM");
  await expect(form.locator("[role=alert]")).toContainText("외부 AI 서비스에 문제가");
  await expect(form.locator("[role=alert]")).not.toContainText("사용량 제한");
  await expect(page.locator('[data-view] a[href="#create"]')).toBeVisible();
});

test("unavailable AI model preserves the text and manual entry", async ({ page }) => {
  const state = await mockApi(page);
  state.extractStatus = 503;
  state.extractErrorCode = "ai_model_unavailable";
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  const form = page.locator("[data-extract-form]");
  await form.locator("[name=text]").fill("Test meeting on June 15 2030 at 3 PM");
  await form.locator("button[type=submit]").click();
  await expect(form.locator("[name=text]")).toHaveValue("Test meeting on June 15 2030 at 3 PM");
  await expect(form.locator("[role=alert]")).toContainText("AI 모델을 현재 사용할 수 없습니다");
  await page.locator('[data-view] a[href="#create"]').click();
  await expect(page.locator("[data-schedule-form]")).toBeVisible();
});

test("AI server timeout is explained without losing the draft", async ({ page }) => {
  const state = await mockApi(page);
  state.extractStatus = 504;
  state.extractErrorCode = "extraction timed out";
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  const form = page.locator("[data-extract-form]");
  await form.locator("[name=text]").fill("Test meeting on June 15 2030 at 3 PM");
  await form.locator("button[type=submit]").click();
  await expect(form.locator("[name=text]")).toHaveValue("Test meeting on June 15 2030 at 3 PM");
  await expect(form.locator("[role=alert]")).toContainText("AI 추출 시간이 초과됐습니다");
  await expect(page.locator('[data-view] a[href="#create"]')).toBeVisible();
});

test("invalid private AI key is identified", async ({ page }) => {
  const state = await mockApi(page);
  state.extractStatus = 502;
  state.extractErrorCode = "ai_key_invalid";
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  const form = page.locator("[data-extract-form]");
  await form.locator("[name=text]").fill("Tomorrow at 3 PM");
  await form.locator("[name=api_key]").fill("private-test-key");
  await form.locator("button[type=submit]").click();
  await expect(form.locator("[name=text]")).toHaveValue("Tomorrow at 3 PM");
  await expect(form.locator("[role=alert]")).toContainText("개인 AI 키가 올바르지 않습니다");
  await expect(page.locator('[data-view] a[href="#create"]')).toBeVisible();
});

test("generic AI extraction failure does not blame the private key", async ({ page }) => {
  const state = await mockApi(page);
  state.extractStatus = 502;
  state.extractErrorCode = "extraction failed";
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  const form = page.locator("[data-extract-form]");
  await form.locator("[name=text]").fill("Test meeting on June 15 2030 at 3 PM");
  await form.locator("button[type=submit]").click();
  await expect(form.locator("[name=text]")).toHaveValue("Test meeting on June 15 2030 at 3 PM");
  await expect(form.locator("[role=alert]")).toContainText("AI 추출 서비스를 사용할 수 없습니다");
  await expect(form.locator("[role=alert]")).not.toContainText("키를 확인");
  await expect(page.locator('[data-view] a[href="#create"]')).toBeVisible();
});

test("AI input errors stay beside the field and focus the first invalid value", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  const form = page.locator("[data-extract-form]");
  await form.locator("[name=text]").fill("   ");
  await form.locator("button[type=submit]").click();
  await expect(form.locator('[data-field-error="text"]')).toContainText("공백만 입력할 수 없고");
  await expect(form.locator("[name=text]")).toBeFocused();
  await form.locator("[name=text]").fill("가".repeat(10001));
  await form.locator("button[type=submit]").click();
  await expect(form.locator('[data-field-error="text"]')).toContainText("10,000자");
  await form.locator("[name=text]").fill("내일 회의");
  await form.locator("[name=timezone]").fill("invalid/zone");
  await form.locator("button[type=submit]").click();
  await expect(form.locator('[data-field-error="timezone"]')).toContainText("IANA 시간대");
  await expect(form.locator("[name=timezone]")).toBeFocused();
  expect(state.calls.filter((call) => call.path.endsWith("/extract"))).toHaveLength(0);
});

test("AI with no events shows zero candidates and creates nothing", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  await page.locator("[data-extract-form] [name=text]").fill("일정 없는 메모");
  await page.locator("[data-extract-form] button[type=submit]").click();
  await expect(page.locator("[data-view]")).toContainText("추출된 일정 후보가 없습니다");
  await expect(page.locator("[data-candidate]")).toHaveCount(0);
  expect(state.calls.filter((call) => call.method === "POST" && call.path === "/v1/core/schedules")).toHaveLength(0);
});

test("late AI extraction cannot replace a newer draft after navigation", async ({ page }) => {
  const state = await mockApi(page);
  let releaseOld;
  state.extractGate = new Promise((resolve) => { releaseOld = resolve; });
  state.extractCandidates = [{ title: "Old", start_at: "2030-06-15T05:30:00Z" }];
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  await page.locator("[data-extract-form] [name=text]").fill("Old text");
  await page.locator("[data-extract-form] button[type=submit]").click();
  await expect.poll(() => state.calls.filter((call) => call.path.endsWith("/extract")).length).toBe(1);
  await navigate(page, "schedules");
  await navigate(page, "extract");
  state.extractGate = null;
  state.extractCandidates = [{ title: "New", start_at: "2030-06-16T05:30:00Z" }];
  await page.locator("[data-extract-form] [name=text]").fill("New text");
  await page.locator("[data-extract-form] button[type=submit]").click();
  await expect(page.locator("[data-candidate] [name=title]")).toHaveValue("New");
  releaseOld();
  await expect(page.locator("[data-extract-form] [name=text]")).toHaveValue("New text");
  await expect(page.locator("[data-candidate] [name=title]")).toHaveValue("New");
});

test("AI reference instant and timezone can be reviewed and changed", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  const form = page.locator("[data-extract-form]");
  await expect(form).toContainText("기준 일시 (브라우저 시간대");
  await form.locator("[name=text]").fill("다음 주 회의");
  await form.locator("[name=now]").fill("2030-06-15T09:00");
  await form.locator("[name=timezone]").fill("Asia/Seoul");
  await form.locator("button[type=submit]").click();
  await expect(page.locator("[data-extract-form] button[type=submit]")).toBeEnabled();
  const first = state.calls.find((call) => call.path.endsWith("/extract"));
  await form.locator("[name=now]").fill("2030-06-16T09:00");
  await form.locator("button[type=submit]").click();
  await expect.poll(() => state.calls.filter((call) => call.path.endsWith("/extract")).length).toBe(2);
  const second = state.calls.findLast((call) => call.path.endsWith("/extract"));
  expect(second.body.now).not.toBe(first.body.now);
  expect(second.body.timezone).toBe("Asia/Seoul");
});

test("AI with no configured key is disabled until a private key is entered", async ({ page }) => {
  const state = await mockApi(page);
  state.extractStatus = 502;
  state.extractErrorCode = "ai_key_unavailable";
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  const form = page.locator("[data-extract-form]");
  await form.locator("[name=text]").fill("Tomorrow at 3 PM");
  await form.locator("button[type=submit]").click();
  await expect(form.locator("[role=alert]")).toContainText("공용 키가 설정되지 않았습니다");
  await expect(form.locator("button[type=submit]")).toBeDisabled();
  await expect(page.locator('[data-view] a[href="#create"]')).toBeVisible();
  await form.locator("[name=api_key]").fill("private-test-key");
  await expect(form.locator("button[type=submit]")).toBeEnabled();
});

test("manual schedule keeps optional time fields and verifies the saved detail", async ({ page }) => {
  const state = await mockApi(page);
  enableTelegramReminder(state);
  await page.goto("/");
  await login(page);
  await navigate(page, "create");
  const form = page.locator("[data-schedule-form]");
  await form.locator("[name=title]").fill("종일 행사");
  await form.locator("[name=start_at]").fill("2030-06-15T09:00");
  await form.locator("[name=end_at]").fill("2030-06-16T00:00");
  await form.locator("[name=all_day]").check();
  await form.locator("[name=reminder_minutes]").fill("10");
  await form.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/#schedules$/);
  const create = state.calls.find((call) => call.method === "POST" && call.path.endsWith("/schedules"));
  expect(create.body).toMatchObject({ all_day: true, start_date: "2030-06-15", end_date: "2030-06-16", reminders: [{ minutes_before: 10, channel: "telegram" }] });
  expect(state.calls.some((call) => call.method === "GET" && call.path.endsWith("/schedules/test-schedule"))).toBe(true);
  await page.locator("[data-detail-id]").click();
  await expect(page.locator("dialog")).toContainText("종일 행사");
  await page.locator("[data-close-detail]").click();
});

test("ICS all-day detail keeps date-only values and blocks reminders when Telegram is unavailable", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "imported-all-day", title: "Imported holiday", start_at: "2030-06-14T15:00:00Z", end_at: "2030-06-15T15:00:00Z", start_date: "2030-06-15", end_date: "2030-06-16", timezone: "Pacific/Auckland", all_day: true, source: "ics", status: "confirmed" }];
  state.notifyCapabilitiesStatus = 503;
  state.notifyChannelsStatus = 503;
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator('[data-detail-id="imported-all-day"]').click();
  const detail = page.locator("dialog");
  await expect(detail).toContainText("2030-06-15");
  await expect(detail).toContainText("2030-06-16");
  await expect(detail).toContainText("iCalendar");
  await expect(detail.locator("[data-all-day-reminder-basis]")).toContainText("09:00");
  await expect(detail.locator("[data-add-reminder]")).toHaveCount(0);
  expect(state.calls.some((call) => call.method === "POST" && call.path.endsWith("/reminders"))).toBe(false);
});

test("past schedule can be recorded without reminders while notify is unavailable", async ({ page }) => {
  const state = await mockApi(page);
  state.notifyCapabilitiesStatus = 503;
  state.notifyChannelsStatus = 503;
  await page.goto("/");
  await login(page);
  await navigate(page, "create");
  const form = page.locator("[data-schedule-form]");
  await expect(page.locator("[data-view]")).toContainText("DST가 겹치는 시각은 첫 번째 또는 두 번째 시각을 선택하세요");
  await form.locator("[name=title]").fill("지난 기록");
  await form.locator("[name=start_at]").fill("2030-05-31T09:00");
  await expect(form.locator("[name=reminder_minutes]")).toBeDisabled();
  await form.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/#schedules$/);
  const create = state.calls.find((call) => call.method === "POST" && call.path === "/v1/core/schedules");
  expect(create.body.local_start_at).toBe("2030-05-31T09:00:00");
  expect(create.body.reminders).toBeUndefined();
  expect(state.calls.some((call) => call.path.includes("/reminders") && call.method === "POST")).toBe(false);
  await page.locator("[data-toggle-past]").click();
  await expect(page.locator("[data-view]")).toContainText("지난 기록");
});

test("logout discards a late detail response", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "future", title: "비공개 일정", start_at: "2030-06-15T09:00:00Z", status: "confirmed", source: "manual" }];
  let release;
  state.detailGate = new Promise((resolve) => { release = resolve; });
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator("[data-detail-id]").click();
  await expect.poll(() => state.calls.some((call) => call.method === "GET" && call.path.endsWith("/schedules/future"))).toBe(true);
  const menu = page.locator("button[data-menu-toggle]").first();
  if (await menu.isVisible()) await menu.click();
  await page.locator("[data-logout]").click();
  release();
  await expect(page.locator("[data-authenticated]")).toBeHidden();
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator("[data-view]")).toBeEmpty();
});

test("inaccessible detail removes private list content", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "inaccessible", title: "비공개 상세", start_at: "2030-06-15T09:00:00Z", status: "confirmed" }];
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  state.detailStatus = 403;
  await page.locator("[data-detail-id]").click();
  await expect(page.locator("[data-view]")).not.toContainText("비공개 상세");
  await expect(page.locator("[data-toast]")).toContainText("접근 권한이 사라졌습니다");
  await expect(page.locator("dialog")).toHaveCount(0);
});

test("deleted detail closes when a reminder action returns 404", async ({ page }) => {
  const state = await mockApi(page);
  enableTelegramReminder(state);
  state.reminderStatus = 404;
  state.schedules = [{ id: "removed", title: "삭제된 비공개 일정", start_at: "2030-06-15T09:00:00Z", status: "confirmed" }];
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator("[data-detail-id]").click();
  await expect(page.locator("dialog")).toContainText("삭제된 비공개 일정");
  await page.locator("[data-add-reminder] button[type=submit]").click();
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator("[data-view]")).not.toContainText("삭제된 비공개 일정");
  await expect(page.locator("[data-toast]")).toContainText("목록에서 제거했습니다");
});

test("reminder action shows progress and restores its button after failure", async ({ page }) => {
  const state = await mockApi(page);
  enableTelegramReminder(state);
  state.schedules = [{ id: "reminder", title: "리마인더 일정", start_at: "2030-06-15T09:00:00Z", status: "confirmed" }];
  state.reminderStatus = 503;
  let releaseReminder;
  state.reminderGate = new Promise((resolve) => { releaseReminder = resolve; });
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator("[data-detail-id]").click();
  const button = page.locator("[data-add-reminder] button[type=submit]");
  await button.click();
  await expect(button).toBeDisabled();
  await expect(button).toHaveText("추가 중…");
  releaseReminder();
  await expect(button).toBeEnabled();
  await expect(button).toHaveText("리마인더 추가");
  state.reminderStatus = 201;
  state.reminderGate = null;
  await button.click();
  await expect(page.locator("dialog")).toContainText("10분 전");
});

test("logout discards a late delete response", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "late-delete", title: "첫 계정 일정", start_at: "2030-06-15T09:00:00Z", status: "confirmed" }];
  let releaseDelete;
  state.deleteGate = new Promise((resolve) => { releaseDelete = resolve; });
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("[data-delete-id]").click();
  await expect(page.locator("[data-delete-id]")).toBeDisabled();
  const menu = page.locator("button[data-menu-toggle]").first();
  if (await menu.isVisible()) await menu.click();
  await page.locator("[data-logout]").click();
  releaseDelete();
  await expect(page.locator("[data-authenticated]")).toBeHidden();
  await expect(page.locator("[data-view]")).toBeEmpty();
  await expect(page.locator("[data-toast]")).not.toContainText("일정이 삭제되었습니다");
});

test("schedule period uses an inclusive local end date and keeps dashboard data", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "future", title: "기간 일정", start_at: "2030-01-01T09:00:00Z", status: "confirmed", source: "manual" }];
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const form = page.locator("[data-period-form]");
  await form.locator("[name=from]").fill("2030-01-01");
  await form.locator("[name=to]").fill("2030-01-02");
  await form.locator("button[type=submit]").click();
  await expect.poll(() => state.calls.findLast((call) => call.method === "GET" && call.path.endsWith("/schedules"))?.query).toContain("limit=20");
  const query = new URLSearchParams(state.calls.findLast((call) => call.method === "GET" && call.path.endsWith("/schedules")).query);
  expect(new Date(query.get("to")).getTime() - new Date(query.get("from")).getTime()).toBe(2 * 86400000);
  await expect(page.locator("[data-view]")).toContainText("기간 일정");
  await navigate(page, "dashboard");
  await expect(page.locator("[data-view]")).toContainText("향후 90일 일정");
});

test("bounded schedule search loads the next server cursor without repeating the first page", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = Array.from({ length: 25 }, (_, index) => ({ id: `range-${index}`, title: `검색 대상 ${index}`, location: "회의실", start_at: `2030-01-${String(index + 1).padStart(2, "0")}T09:00:00Z`, status: "confirmed" }));
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const form = page.locator("[data-period-form]");
  await form.locator('[name="from"]').fill("2030-01-01");
  await form.locator('[name="to"]').fill("2030-01-31");
  await form.locator('[name="q"]').fill("검색 대상");
  await form.locator('[name="status"]').selectOption("confirmed");
  await form.locator("button[type=submit]").click();
  await expect(page.locator("[data-view] [data-load-more]")).toBeVisible();
  await expect(page.locator("[data-view]")).toContainText("검색 대상 0");
  await page.locator("[data-load-more]").click();
  await expect(page.locator("[data-view]")).toContainText("검색 대상 24");
  await expect(page.locator("[data-detail-id]")).toHaveCount(25);
  const pagedCalls = state.calls.filter((call) => { const params = new URLSearchParams(call.query); return call.method === "GET" && call.path.endsWith("/schedules") && params.has("limit") && params.has("q"); });
  expect(pagedCalls).toHaveLength(2);
  expect(new URLSearchParams(pagedCalls[0].query).get("q")).toBe("검색 대상");
  expect(new URLSearchParams(pagedCalls[1].query).get("cursor")).toBe("20");
});

test("calendar day, week, and month controls query date windows and render a responsive calendar", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "calendar-event", title: "달력 일정", start_at: "2030-06-01T15:00:00Z", status: "confirmed" }];
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.getByRole("button", { name: "오늘" }).click();
  await expect(page.locator(".calendar-grid.week")).toBeVisible();
  await expect(page.locator(".calendar-event")).toContainText("달력 일정");
  await page.getByRole("button", { name: "일", exact: true }).click();
  await expect(page.locator(".calendar-grid.day")).toBeVisible();
  await page.getByRole("button", { name: "월", exact: true }).click();
  await expect(page.locator(".calendar-grid.month")).toBeVisible();
  const form = page.locator("[data-period-form]");
  await expect(form.locator("[name=from]")).toHaveValue(/-01$/);
  await noPageOverflow(page);
  const calendarQueries = state.calls.filter((call) => call.method === "GET" && call.path.endsWith("/schedules") && new URLSearchParams(call.query).has("from"));
  expect(calendarQueries.length).toBeGreaterThanOrEqual(3);
  expect(calendarQueries.every((call) => new URLSearchParams(call.query).get("timezone") === "Asia/Seoul")).toBe(true);
});

test("bounded schedule pages retain prior rows and refresh latest results", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = Array.from({ length: 25 }, (_, index) => ({ id: `s-${index}`, title: `Schedule ${String(index).padStart(2, "0")}`, start_at: `2030-06-${String(index + 1).padStart(2, "0")}T09:00:00Z`, status: "confirmed", source: "manual" }));
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await expect(page.locator("[data-view]")).toContainText("20개 표시 · 더 많은 결과가 있습니다.");
  await expect(page.locator("[data-view]")).toContainText("Schedule 00");
  await page.locator("[data-load-more]").click();
  await expect(page.locator("[data-view]")).toContainText("Schedule 20");
  await expect(page.locator("[data-view]")).toContainText("Schedule 00");
  state.schedules.push({ id: "s-25", title: "Schedule 25", start_at: "2030-06-26T09:00:00Z", status: "confirmed", source: "manual" });
  await page.locator("[data-refresh-list]").click();
  await expect(page.locator("[data-view]")).toContainText("20개 표시");
  await page.locator("[data-load-more]").click();
  await expect(page.locator("[data-view]")).toContainText("Schedule 25");
});
test("changing display timezone leaves stored instants unchanged", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [{ id: "future", title: "세계 회의", start_at: "2030-06-15T09:00:00Z", status: "confirmed", source: "manual" }];
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator("[data-display-timezone]").selectOption("UTC");
  await expect(page.locator("[data-view]")).toContainText("오전 9:00");
  await page.locator("[data-detail-id]").click();
  await expect(page.locator("dialog")).toContainText("표시 시간대: UTC");
  expect(state.schedules[0].start_at).toBe("2030-06-15T09:00:00Z");
});

test("dashboard labels bounded summary without claiming a total schedule count", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = [
    { id: "a", title: "Today meeting", start_at: "2030-06-01T03:00:00Z", status: "confirmed" },
    { id: "b", title: "Cancelled", start_at: "2030-06-01T04:00:00Z", status: "cancelled" },
  ];
  await page.goto("/");
  await login(page);
  await expect(page.locator("[aria-label='일정 조회 범위']")).toContainText("향후 90일 일정");
  await expect(page.locator("[aria-label='일정 조회 범위']")).toContainText("현재 페이지 2개");
  await expect(page.locator("[data-view]")).not.toContainText("Cancelled");
});
test("schedule errors appear beside fields and focus the first invalid field", async ({ page }) => {
  const state = await mockApi(page);
  await page.goto("/");
  await login(page);
  await navigate(page, "create");
  const form = page.locator("[data-schedule-form]");
  await form.locator("[name=title]").fill("   ");
  await form.locator("[name=start_at]").fill("2030-06-15T10:00");
  await form.locator("[name=end_at]").fill("2030-06-15T09:00");
  await form.locator("button[type=submit]").click();
  await expect(form.locator('[data-field-error="title"]')).toContainText("제목을 입력");
  await expect(form.locator('[data-field-error="end_at"]')).toContainText("종료 시간");
  await expect(form.locator("[name=title]")).toBeFocused();
  await form.locator("[name=title]").fill("정상 일정");
  await form.locator("button[type=submit]").click();
  await expect(form.locator("[name=end_at]")).toBeFocused();
  expect(state.calls.filter((call) => call.method === "POST" && call.path.endsWith("/schedules"))).toHaveLength(0);
});

test("malformed AI candidate is isolated and cannot be saved before correction", async ({ page }) => {
  const state = await mockApi(page);
  state.extractCandidates = [
    { title: "정상", start_at: "2030-06-15T09:00:00Z", all_day: false, issues: [] },
    { title: 42, start_at: "not-a-date", issues: "invalid" },
  ];
  await page.goto("/");
  await login(page);
  await navigate(page, "extract");
  await page.locator("[data-extract-form] [name=text]").fill("정상 일정과 잘못된 일정");
  await page.locator("[data-extract-form] button[type=submit]").click();
  await expect.poll(() => state.calls.some((call) => call.path.endsWith("/extract"))).toBe(true);
    await expect(page.locator("[data-candidate]")).toHaveCount(2);
  await expect(page.locator('[data-candidate="1"]')).toContainText("AI 후보 필드 형식");
  await page.locator("[data-candidates-form] button[type=submit]").click();
  await expect(page.locator('[data-candidate="1"] [data-field-error="start_at"]')).toContainText("올바른 시작 시간");
  expect(state.schedules).toHaveLength(0);
  await page.locator('[data-candidate="1"] [name=selected]').uncheck();
  await page.locator("[data-candidates-form] button[type=submit]").click();
  await expect(page.locator('[data-candidate="0"]')).toContainText("저장됨");
  expect(state.schedules).toHaveLength(1);
});

test("lost create response offers confirmation with the same operation key", async ({ page }) => {
  const state = await mockApi(page);
  state.saveResponseLost = true;
  await page.goto("/");
  await login(page);
  await navigate(page, "create");
  const form = page.locator("[data-schedule-form]");
  await form.locator("[name=title]").fill("응답 유실 일정");
  await form.locator("[name=start_at]").fill("2030-06-15T09:00");
  await form.locator("button[type=submit]").click();
  await expect(form.locator("[role=alert]")).toContainText("저장 여부를 확인할 수 없습니다");
  await form.getByRole("button", { name: "같은 작업 결과 확인" }).click();
  await expect(page).toHaveURL(/#schedules$/);
  const calls = state.calls.filter((call) => call.method === "POST" && call.path.endsWith("/schedules"));
  expect(calls).toHaveLength(2);
  expect(calls[0].headers["idempotency-key"]).toBe(calls[1].headers["idempotency-key"]);
  expect(state.schedules).toHaveLength(1);
});

test("source filter keeps search and cursor, exports only period and source, then resets", async ({ page }) => {
  const state = await mockApi(page);
  state.schedules = Array.from({ length: 22 }, (_, i) => ({
    id: String(i), title: "회의 " + i, source: i ? "ai" : "ics", status: "confirmed", start_at: "2030-06-02T05:00:00Z"
  }));
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const form = page.locator("[data-period-form]");
  await form.locator("[name=from]").fill("2030-06-02");
  await form.locator("[name=to]").fill("2030-06-02");
  await form.locator("[name=q]").fill("회의");
  await form.locator("[name=status]").selectOption("confirmed");
  const source = form.getByLabel("일정 출처");
  await source.selectOption("ai");
  await form.locator("[type=submit]").click();
  await expect(page.locator("[data-detail-id]")).toHaveCount(20);
  await page.locator("[data-load-more]").click();
  await expect(page.locator("[data-detail-id]")).toHaveCount(21);
  const params = () => new URLSearchParams(state.calls.filter((call) => call.path.endsWith("/schedules")).at(-1).query);
  expect(Object.fromEntries(params())).toMatchObject({ source: "ai", status: "confirmed", q: "회의", cursor: "20" });
  await source.selectOption("ics");
  await form.locator("[type=submit]").click();
  await expect(page.locator("[data-detail-id]")).toHaveCount(1);
  expect(params().has("cursor")).toBe(false);
  await expect(source).toHaveValue("ics");
  const table = page.locator(".schedule-browser .table-wrap");
  await expect(table.locator("tbody td:nth-child(3)")).toBeVisible();
  await expect(table.locator(".badge")).toHaveText("확정");
  expect(await table.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  state.legacyExport = true;
  const downloads = [];
  page.on("download", (file) => downloads.push(file));
  await page.locator("[data-ics-export]").click();
  await expect(page.getByRole("alert")).toContainText("다운로드를 중단했습니다");
  expect(downloads).toHaveLength(0);
  state.legacyExport = false;
  const download = page.waitForEvent("download");
  await page.locator("[data-ics-export]").click();
  await download;
  const query = state.calls.find((call) => call.path.endsWith("/schedules.ics")).query;
  expect(Object.fromEntries(new URLSearchParams(query))).toEqual({ from: params().get("from"), to: params().get("to"), source: "ics", timezone: params().get("timezone") });
  expect(downloads).toHaveLength(1);
  await form.locator("[data-clear-period]").click();
  await expect(source).toHaveValue("");
  await page.locator("[data-refresh-list]").click();
  await expect(page.locator("[data-detail-id]")).toHaveCount(20);
  expect(params().has("source")).toBe(false);
  await noPageOverflow(page);
});

test("session expiry only shows valid current refresh timestamps", async ({ page }) => {
  const state = await mockApi(page);
  const expiry = "2030-06-12T08:30:45.123Z";
  state.sessions.push({ ...state.sessions[0], family_id: "b", refresh_expires_at: "2030-02-30T08:00:00Z" },
    { ...state.sessions[0], family_id: "c", is_current: true, refresh_expires_at: expiry });
  await page.goto("/");
  await login(page);
  await navigate(page, "settings");
  await expect(page.locator(".schedule-item time")).toHaveCount(1);
  const current = page.locator(".session-list .schedule-item").filter({ has: page.locator("time") });
  expect(await current.locator("strong").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(page.locator(".schedule-item time")).toHaveAttribute("datetime", expiry);
  await expect(page.locator(".schedule-item").filter({ hasText: "현재 세션" })).toContainText("현재 갱신 토큰 만료");
});

test("scoped history is on demand, rejects older and mixed results, retries and discards stale dialogs", async ({ page }) => {
  const state = await mockApi(page);
  state.legacyHistory = true;
  const id = "12345678-1234-4567-890a-123456789abc";
  const other = "12345678-1234-4567-890a-123456789abd";
  state.schedules = [id, other].map((id) => ({ id, title: "일정", status: "confirmed", start_at: "2030-06-02T05:00:00Z" }));
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator("[data-detail-id]").first().click();
  const history = page.locator("[data-schedule-history]");
  const button = history.getByRole("button");
  const requests = () => state.calls.filter((call) => call.path === "/v1/notify/notifications");
  await expect(button).toBeEnabled();
  expect(requests()).toHaveLength(0);
  await button.press("Enter");
  await expect(history).toContainText("확인할 수 없습니다");
  expect(Object.fromEntries(new URLSearchParams(requests()[0].query))).toEqual({
    schedule_id: id, view: "recent", days: "30", limit: "100",
  });
  const params = new URLSearchParams(requests()[1].query);
  expect(params.get("schedule_id")).toBe(id);
  expect(Date.parse(params.get("to")) - Date.parse(params.get("from"))).toBe(30 * 86400000);
  const row = { schedule_id: id, channel: "<svg>", status: "sent", attempt_count: 2, scheduled_at: "2030-05-31T11:00:00Z" };
  state.notificationHistoryStatus = 503;
  await button.click();
  await expect(history).toContainText("불러올 수 없습니다");
  state.notificationHistoryStatus = 200;
  state.historyPayload = { schedule_id: id, notifications: [row, { ...row, schedule_id: other }] };
  await button.click();
  await expect(history).toContainText("확인할 수 없습니다");
  await expect(history).not.toContainText("발송 접수");
  state.historyPayload.notifications = [];
  await button.click();
  await expect(history).toContainText("기록이 없습니다");
  state.historyPayload.notifications = [row];
  await button.click();
  await expect(history).toContainText("<svg> · 발송 접수");
  const summary = history.locator("strong");
  expect(await summary.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(history.locator("svg")).toHaveCount(0);
  await expect(history).toContainText("시도 2회");
  let release;
  state.historyGate = new Promise((resolve) => { release = resolve; });
  await button.click();
  await expect(history).toContainText("불러오는 중");
  await page.keyboard.press("Escape");
  await page.locator("[data-detail-id]").last().click();
  await expect(button).toHaveText("알림 기록 조회");
  const response = page.waitForResponse((res) => res.url().includes("/notifications?"));
  release();
  await response;
  await expect(history).not.toContainText("발송 접수");
});

async function openWeeklyAvailability(page, respond) {
  const state = await mockApi(page);
  state.planning = { weekdays: [1, 5, 7], start_time: "09:00", end_time: "17:00", duration_minutes: 45, buffer_minutes: 15 };
  const searches = [];
  await page.route(apiOrigin + "/v1/core/schedules/availability/week?*", async (route) => {
    const request = route.request();
    if (request.method() !== "GET") return route.fallback();
    expect(request.headers().authorization).toBe("Bearer test-access");
    const query = Object.fromEntries(new URL(request.url()).searchParams);
    query.weekdays = query.weekdays.split(",").map(Number);
    query.duration_minutes = Number(query.duration_minutes);
    if (query.buffer_minutes !== undefined) query.buffer_minutes = Number(query.buffer_minutes);
    searches.push(query);
    await route.fulfill({ json: await respond(query, searches.length) });
  });
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.clock.fastForward(5000);
  const panel = page.locator(".availability");
  await panel.locator(":scope > summary").click();
  await expect(panel.locator("[data-plan-summary]")).toContainText("월·금·일");
  const daily = panel.getByRole("radio", { name: "하루" });
  await expect(daily).toBeChecked();
  const weekly = panel.getByRole("radio", { name: "7일" });
  await daily.press("ArrowRight");
  await expect(weekly).toBeChecked();
  await expect(panel.locator(".planning-weekdays")).toBeVisible();
  const field = (name) => panel.locator("[name=" + name + "]");
  return { state, searches, panel, daily, weekly, field, submit: panel.locator("[data-availability] [type=submit]") };
}

test("weekly availability uses preferred days across year-end and opens an exact local draft", async ({ page }, testInfo) => {
  const { state, searches, panel, field, submit } = await openWeeklyAvailability(page, (query) => ({
    ...query, days: [
      { date: "2032-12-31", slots: [] },
      { date: "2033-01-02", slots: [{ start_at: "2033-01-01T20:00:00Z", end_at: "2033-01-01T20:45:00Z", available_until: "2033-01-01T21:00:00Z" }] },
      { date: "2033-01-03", slots: [{ start_at: "2033-01-02T21:00:00Z", end_at: "2033-01-02T21:45:00Z", available_until: "2033-01-03T00:00:00Z" }] },
    ],
  }));
  await field("date").fill("2032-12-31");
  await field("timezone").fill("Pacific/Auckland");
  await submit.click();
  const rows = panel.locator(".availability-day");
  await expect(rows).toHaveCount(3);
  expect(searches).toEqual([{
    date: "2032-12-31", timezone: "Pacific/Auckland", start_time: "09:00", end_time: "17:00",
    duration_minutes: 45, buffer_minutes: 15, weekdays: [1, 5, 7],
  }]);
  await expect(rows.first()).toContainText("빈 시간 없음");
  await expect(rows.nth(1).getByRole("button")).toBeVisible();
  await expect(rows.last().locator("button")).toBeHidden();
  await rows.last().locator("summary").press("Enter");
  await expect(rows.last().locator("button")).toBeVisible();
  await noPageOverflow(page);
  await panel.screenshot({ path: testInfo.outputPath("weekly.png"), animations: "disabled" });
  await page.locator("[data-theme-toggle]").first().click();
  await panel.screenshot({ path: testInfo.outputPath("weekly-dark.png"), animations: "disabled" });
  await rows.last().getByRole("button", { name: /2033-01-03/ }).press("Enter");
  const form = page.locator("[data-schedule-form]");
  await expect(form.locator("[name=start_at]")).toHaveValue("2033-01-03T10:00");
  await expect(form.locator("[name=end_at]")).toHaveValue("2033-01-03T10:45");
  await expect(form.locator("[name=timezone]")).toHaveValue("Pacific/Auckland");
  expect(state.schedules).toHaveLength(0);
  expect(state.calls.some((call) => call.path.endsWith("/planning") && call.method === "PUT")).toBe(false);
});

test("weekly availability handles DST per date, blocks incomplete replies and clears stale weekday results", async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { searches, panel, field, submit, daily } = await openWeeklyAvailability(page, async (query, count) => {
    if (count === 1) return { ...query, days: [{ date: "2030-03-09", slots: [] }] };
    if (count === 2) await gate;
    return { ...query, days: [
      { date: "2030-03-09", slots: [{ start_at: "2030-03-09T07:30:00Z", end_at: "2030-03-09T08:15:00Z", available_until: "2030-03-09T10:00:00Z" }] },
      { date: "2030-03-10", slots: [], error: "nonexistent_local_time" },
    ] };
  });
  await field("date").fill("2030-03-09");
  await field("timezone").fill("America/New_York");
  await field("start_time").fill("02:30");
  await field("buffer_minutes").fill("0");
  await panel.getByRole("button", { name: "주말" }).click();
  await panel.getByRole("button", { name: "토요일" }).click();
  await panel.getByRole("button", { name: "일요일" }).click();
  await submit.click();
  await expect(panel.getByRole("status")).toContainText("요일을 하나 이상");
  expect(searches).toHaveLength(0);
  await panel.getByRole("button", { name: "주말" }).click();
  await submit.click();
  await expect(panel.getByRole("status")).toContainText("조회 조건과 맞지 않는 결과");
  await expect(panel.locator(".availability-day")).toHaveCount(0);
  await submit.click();
  await expect.poll(() => searches.length).toBe(2);
  await panel.getByRole("button", { name: "평일" }).click();
  await expect(submit).toBeEnabled();
  release();
  await expect(panel.getByRole("status")).toBeEmpty();
  await panel.getByRole("button", { name: "주말" }).click();
  await submit.click();
  const rows = panel.locator(".availability-day");
  await expect(rows).toHaveCount(2);
  expect(searches.at(-1).weekdays).toEqual([6, 7]);
  expect(searches.at(-1).buffer_minutes).toBeUndefined();
  await rows.last().locator("summary").click();
  await expect(rows.last()).toContainText("존재하지 않는 시각");
  await expect(rows.first().locator("button")).toBeVisible();
  await daily.check();
  await expect(rows).toHaveCount(0);
  await expect(panel.locator(".planning-weekdays")).toBeHidden();
});

async function openAvailability(page, respond) {
  const state = await mockApi(page);
  const searches = [];
  await page.route(apiOrigin + "/v1/core/schedules/availability?*", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const request = route.request();
    expect(request.headers().authorization).toBe("Bearer test-access");
    const query = Object.fromEntries(new URL(request.url()).searchParams);
    query.duration_minutes = Number(query.duration_minutes);
    if (query.buffer_minutes !== undefined) query.buffer_minutes = Number(query.buffer_minutes);
    searches.push(query);
    await route.fulfill(await respond(query, searches.length));
  });
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  const panel = page.locator(".availability");
  await page.clock.fastForward(5000);
  await panel.locator("summary").press("Enter");
  const field = (name) => panel.locator("[name=" + name + "]");
  const submit = panel.getByRole("button", { name: /조회|시도/ });
  expect(searches).toHaveLength(0);
  return { state, searches, panel, field, submit };
}

test("availability rejects an omitted gap on older servers and clears buffered suggestions on edit", async ({ page }) => {
  const { searches, panel, field, submit } = await openAvailability(page, (query, count) => ({
    json: { ...query, buffer_minutes: count === 1 ? undefined : query.buffer_minutes, slots: [
      { start_at: "2030-06-04T01:30:00Z", end_at: "2030-06-04T02:30:00Z", available_until: "2030-06-04T03:00:00Z" },
    ] },
  }));
  await field("date").fill("2030-06-04");
  await field("timezone").fill("Asia/Seoul");
  await field("start_time").fill("10:00");
  await field("end_time").fill("16:00");
  await field("buffer_minutes").fill("121");
  await submit.click();
  expect(searches).toHaveLength(0);
  await field("buffer_minutes").fill("15");
  await submit.click();
  await expect(panel).toContainText("조회 조건과 맞지 않는 결과");
  await expect(panel.getByRole("listitem")).toHaveCount(0);
  await submit.click();
  await expect(panel.getByRole("listitem")).toHaveCount(1);
  expect(searches.map((q) => q.buffer_minutes)).toEqual([15, 15]);
  await expect(panel.locator("[role=status]")).toContainText("간격 15분");
  await field("buffer_minutes").fill("0");
  await expect(panel.getByRole("listitem")).toHaveCount(0);
  await noPageOverflow(page);
});

test("availability previews local gaps, protects a selected draft and waits for explicit save", async ({ page }, testInfo) => {
  const { state, searches, panel, field, submit } = await openAvailability(page, (query) => ({
    json: { ...query, slots: [
      { start_at: "2030-06-04T01:30:00Z", end_at: "2030-06-04T02:15:00Z", available_until: "2030-06-04T03:00:00Z" },
      { start_at: "2030-06-04T05:00:00Z", end_at: "2030-06-04T05:45:00Z", available_until: "2030-06-04T05:45:00Z" },
    ] },
  }));
  await field("date").fill("2030-06-04");
  await field("timezone").fill("Asia/Seoul");
  await field("start_time").fill("10:00");
  await field("end_time").fill("16:00");
  await field("duration_minutes").fill("45");
  await submit.click();
  await expect(panel.getByRole("listitem")).toHaveCount(2);
  expect(searches).toEqual([{ date: "2030-06-04", timezone: "Asia/Seoul", start_time: "10:00", end_time: "16:00", duration_minutes: 45 }]);
  await expect(panel).toContainText("종료 후 45분 여유");
  await noPageOverflow(page);
  await panel.screenshot({ path: testInfo.outputPath("availability.png") });
  await panel.getByRole("button", { name: "10:30 – 11:15 일정 초안 만들기" }).press("Enter");
  const form = page.locator("[data-schedule-form]");
  await expect(form.locator("[name=title]")).toBeFocused();
  await expect(form.locator("[name=timezone]")).toHaveValue("Asia/Seoul");
  await expect(form.locator("[name=start_at]")).toHaveValue("2030-06-04T10:30");
  await expect(form.locator("[name=end_at]")).toHaveValue("2030-06-04T11:15");
  expect(state.schedules).toHaveLength(0);
  const dialog = page.waitForEvent("dialog").then((dialog) => dialog.dismiss());
  await navigate(page, "schedules");
  await dialog;
  await expect(page).toHaveURL(/#create$/);
  await form.locator("[name=title]").fill("회의");
  await form.locator("button[type=submit]").click();
  await expect.poll(() => state.schedules.length).toBe(1);
  expect(state.schedules[0]).toMatchObject({ title: "회의", timezone: "Asia/Seoul", local_start_at: "2030-06-04T10:30:00", local_end_at: "2030-06-04T11:15:00" });
});

test("availability blocks bad input and incomplete results, explains errors and ignores stale searches", async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { searches, panel, field, submit } = await openAvailability(page, async (query, count) => {
    if (count === 1) await gate;
    if (count === 2) return { status: 422, json: { code: "availability_limit_exceeded", error: "too many" } };
    if (count === 3) return { status: 422, json: { code: "nonexistent_local_time" } };
    if (count === 4) return { status: 422, json: { code: "ambiguous_local_time" } };
    if (count === 5) return { json: { ...query, slots: [{}] } };
    return { json: { ...query, slots: [] } };
  });
  await field("timezone").fill("UTC");
  await field("start_time").fill("20:00");
  await submit.click();
  await expect(field("end_time")).toBeFocused();
  expect(searches).toHaveLength(0);
  await field("start_time").fill("08:00");
  await submit.click();
  await expect(submit).toBeDisabled();
  await expect.poll(() => searches.length).toBe(1);
  await field("duration_minutes").fill("30");
  await submit.click();
  await expect(panel).toContainText("1,000건");
  release();
  await expect(panel).toContainText("1,000건");
  for (const message of ["존재하지 않는 시각", "두 번 나타나는 시각", "조회 조건과 맞지 않는 결과", "조건에 맞는 빈 시간이 없습니다"]) {
    await submit.click();
    await expect(panel).toContainText(message);
    await expect(panel.getByRole("listitem")).toHaveCount(0);
  }
});

test("availability keeps both DST folds during schedule creation", async ({ page }) => {
  const { state, panel, field, submit } = await openAvailability(page, (query) => ({
    json: { ...query, slots: [{
      start_at: "2030-11-03T05:15:00Z", end_at: "2030-11-03T06:15:00Z", available_until: "2030-11-03T07:00:00Z",
      start_fold: "earlier", end_fold: "later",
    }] },
  }));
  await field("date").fill("2030-11-03");
  await field("timezone").fill("America/New_York");
  await field("start_time").fill("00:00");
  await field("end_time").fill("04:00");
  await submit.click();
  await panel.getByRole("button", { name: /첫 번째.*두 번째/ }).click();
  const form = page.locator("[data-schedule-form]");
  await form.locator("[name=title]").fill("전환 시간");
  await form.locator("button[type=submit]").click();
  await expect.poll(() => state.schedules.length).toBe(1);
  expect(state.schedules[0]).toMatchObject({
    local_start_at: "2030-11-03T01:15:00", local_end_at: "2030-11-03T01:15:00",
    timezone: "America/New_York", start_fold: "earlier", end_fold: "later",
  });
});

test("availability discards a pending search on logout and isolates the next account", async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { field, submit, searches, panel } = await openAvailability(page, async (query) => {
    await gate;
    return { json: { ...query, slots: [] } };
  });
  await field("date").fill("2035-01-02");
  await submit.click();
  await expect.poll(() => searches.length).toBe(1);
  const logout = page.locator("[data-logout]");
  if (!(await logout.isVisible())) await page.locator("button[data-menu-toggle]").first().click();
  await logout.click();
  await expect(page.locator("[data-login-form]")).toBeVisible();
  await login(page, "next@example.test");
  await navigate(page, "schedules");
  await panel.locator("summary").click();
  release();
  await expect(submit).toBeEnabled();
  await expect(field("date")).not.toHaveValue("2035-01-02");
  await expect(panel.locator("[role=status]")).toBeEmpty();
});

function emptyWeek(query) {
  return { ...query, days: Array.from({ length: 7 }, (_, index) => ({
    date: new Date(Date.parse(query.from_date + "T00:00:00Z") + index * 86400000).toISOString().slice(0, 10),
    confirmed_count: 0, tentative_count: 0, all_day_count: 0, busy_minutes: 0,
    overlap_minutes: 0, conflicts: [], has_more_conflicts: false,
  })) };
}

test("week review compares daily time, opens conflicts once and passes a selected date to availability", async ({ page }, testInfo) => {
  const state = await mockApi(page);
  const id = "d9177b32-a81b-4047-bacf-43b52eb82bd7";
  const row = { id, title: "제품 기획 회의", start_at: "2030-06-02T00:00:00Z", end_at: "2030-06-02T01:30:00Z" };
  state.schedules = [{ ...row, status: "confirmed" }];
  state.weekReview = (query) => {
    const json = emptyWeek(query);
    for (const [i, minutes] of [165, 210, 0, 90, 270, 60, 120].entries()) {
      Object.assign(json.days[i], { busy_minutes: minutes, confirmed_count: minutes ? 2 : 0 });
    }
    Object.assign(json.days[1], {
      confirmed_count: 5, all_day_count: 1, tentative_count: 2, overlap_minutes: 60, has_more_conflicts: true,
      conflicts: [
        row, { ...row, id: id.slice(0, -1) + "8", title: "팀 주간 회의", start_at: "2030-06-02T00:30:00Z" },
        { ...row, id: id.slice(0, -1) + "9", title: "배포 일정 <검토>", start_at: "2030-06-02T01:00:00Z", end_at: null },
      ],
    });
    return { json };
  };
  await page.goto("/");
  await login(page);
  const panel = page.getByRole("region", { name: "7일 일정 요약" });
  await expect(panel.locator("[data-date]")).toHaveCount(7);
  const request = state.calls.find((call) => call.path.endsWith("/week-review"));
  expect(request.headers.authorization).toBe("Bearer test-access");
  const params = new URLSearchParams(request.query);
  const timezone = params.get("timezone");
  const selected = new Date(Date.parse(params.get("from_date")) + 86400000).toISOString().slice(0, 10);
  await panel.locator("[data-date]").first().click();
  await expect(panel.locator("[data-detail-id]")).toHaveCount(0);
  await panel.locator("[data-date]").nth(1).press("Enter");
  await expect(panel).toContainText("확정 5개 (종일 1개 포함) · 미정 2개");
  await expect(panel).toContainText("겹친 일정 · 1시간");
  await expect(panel).toContainText("배포 일정 <검토>");
  await expect(panel).toContainText("시작이 빠른 3개");
  await page.clock.fastForward(5000);
  await noPageOverflow(page);
  await panel.screenshot({ path: testInfo.outputPath("week.png"), animations: "disabled" });
  await page.locator("[data-theme-toggle]").click();
  await panel.screenshot({ path: testInfo.outputPath("week-dark.png"), animations: "disabled" });
  const detail = panel.getByRole("button", { name: "제품 기획 회의 일정 상세" });
  await detail.press("Enter");
  await expect(page.locator("dialog h2")).toHaveText(row.title);
  expect(state.calls.filter((call) => call.path.endsWith("/" + id))).toHaveLength(1);
  await page.keyboard.press("Escape");
  await expect(detail).toBeFocused();
  await panel.locator("[data-find-time]").click();
  await expect(page.locator("[data-availability]")).toBeVisible();
  await expect(page.locator("[data-availability] [name=date]")).toHaveValue(selected);
  await expect(page.locator("[data-availability] [name=timezone]")).toHaveValue(timezone);
  expect(state.calls.some((call) => call.path.endsWith("/availability"))).toBe(false);
});

test("week review errors, empty days and older pending windows leave upcoming schedules usable", async ({ page }) => {
  const state = await mockApi(page);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const queries = [];
  state.weekReview = async (query) => {
    queries.push(query);
    if (queries.length === 1) return { status: 422, json: { code: "week_review_limit_exceeded" } };
    if (queries.length === 2) return { json: { ...query, days: [] } };
    if (queries.length === 4) await gate;
    return { json: emptyWeek(query) };
  };
  state.schedules = [{ id: "week", title: "다가오는 회의", start_at: "2030-06-03T00:00:00Z", status: "confirmed" }];
  await page.goto("/");
  await login(page);
  const panel = page.locator(".week-review");
  await expect(panel).toContainText("조회 한도");
  await expect(page.locator(".schedule-list")).toContainText("다가오는 회의");
  await panel.getByText("요약 다시 시도").click();
  await expect(panel).toContainText("일정 정보를 확인할 수 없습니다");
  await panel.getByText("요약 다시 시도").click();
  await expect(panel).toContainText("확정·미정 일정이 없습니다");
  await panel.getByText("다음 7일").click();
  await expect(panel).toContainText("불러오는 중");
  await expect.poll(() => queries.length).toBe(4);
  await panel.getByRole("button", { name: "오늘", exact: true }).click();
  await expect(panel.locator("[data-date]").first()).toHaveAttribute("data-date", queries[0].from_date);
  release();
  await panel.getByText("이전 7일").click();
  await expect.poll(() => queries.length).toBe(6);
  const delta = (index) => (Date.parse(queries[index].from_date) - Date.parse(queries[0].from_date)) / 86400000;
  expect([delta(3), delta(4), delta(5)]).toEqual([7, 0, -7]);
  await expect(panel.locator("[data-date]").first()).toHaveAttribute("data-date", queries[5].from_date);
});

test("week review does not reuse results or pending requests across accounts", async ({ page }) => {
  const state = await mockApi(page);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  state.weekReview = async (query) => {
    const json = emptyWeek(query);
    if (++calls === 1) {
      json.days[0].confirmed_count = 17;
      await gate;
    }
    return { json };
  };
  await page.goto("/");
  await login(page);
  const panel = page.locator(".week-review");
  await expect.poll(() => calls).toBe(1);
  await expect(panel.getByRole("status")).toBeVisible();
  const logout = page.locator("[data-logout]");
  if (!(await logout.isVisible())) await page.locator("button[data-menu-toggle]").first().click();
  await logout.click();
  await expect(panel).toHaveCount(0);
  await login(page, "another@example.test");
  await expect(panel).toContainText("확정·미정 일정이 없습니다");
  release();
  await panel.locator("[data-date]").first().click();
  await expect(panel).toContainText("확정 0개");
  expect(calls).toBe(2);
});

async function openMove(page, overrides = {}, planning = {}) {
  const state = await mockApi(page);
  const item = {
    id: previewSchedule, revision: 4, title: "주간 보고", status: "confirmed", timezone: "Asia/Seoul",
    start_at: "2030-06-04T01:00:00Z", end_at: "2030-06-04T01:45:00Z", ...overrides,
  };
  state.schedules = [item];
  state.planning = { start_time: "10:00", end_time: "17:00", duration_minutes: 60, ...planning };
  state.upcomingPayload = reminderPreview([{}], { schedule_id: item.id });
  const attempts = [];
  const queries = [];
  await page.route(apiOrigin + "/v1/core/schedules/availability?*", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    query.duration_minutes = Number(query.duration_minutes);
    query.moving_revision = Number(query.moving_revision);
    if (query.buffer_minutes !== undefined) query.buffer_minutes = Number(query.buffer_minutes);
    queries.push(query);
    if (state.searchGate) await state.searchGate;
    const slot = (hour) => {
      const start = query.date + "T" + String(hour).padStart(2, "0") + ":00:00Z";
      return {
        start_at: start, end_at: new Date(Date.parse(start) + query.duration_minutes * 60000).toISOString(),
        available_until: new Date(Date.parse(start) + 3600000).toISOString(),
      };
    };
    const slots = item.timezone ? [slot(1), slot(4)] : [slot(13)];
    if (state.oldCore) delete query.moving_id;
    return route.fulfill({ json: { ...query, slots } });
  });
  await page.route(apiOrigin + "/v1/core/schedules/" + item.id + "/reschedule", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const body = request.postDataJSON();
    attempts.push({ headers: request.headers(), body });
    if (state.moveGate) await state.moveGate;
    if (state.moveFailure === "lost") return route.abort("failed");
    if (state.moveFailure) return route.fulfill(state.moveFailure);
    const duration = Date.parse(item.end_at) - Date.parse(item.start_at);
    item.start_at = body.start_at;
    if (item.end_at) item.end_at = new Date(Date.parse(item.start_at) + duration).toISOString();
    item.revision++;
    return route.fulfill({ json: { ...item, reminders: state.reminders } });
  });
  await page.goto("/");
  await login(page);
  await navigate(page, "schedules");
  await page.locator("[data-detail-id]").first().click();
  const panel = page.locator(".move-schedule");
  await panel.locator("summary").press("Enter");
  await expect(panel.locator("[name=start_time]")).toHaveValue("10:00");
  await page.clock.fastForward(5000);
  return {
    state, attempts, queries, item, panel,
    search: panel.locator("[data-move-form] button"), choice: panel.locator("[data-move-options] button"),
    confirm: panel.locator("[data-move-confirm]"),
  };
}

test("reschedule preserves duration and reminders, confirms once and refreshes previews", async ({ page }, testInfo) => {
  const { state, panel, attempts, queries, confirm, choice, search } = await openMove(page, { series_id: previewSchedule });
  const upcoming = page.locator("[data-schedule-upcoming]");
  await upcoming.getByRole("button").first().click();
  await expect(upcoming).toContainText("방해 금지로 건너뛸 예정");
  await expect(panel).toContainText("이번 회차만 이동");
  expect(queries).toHaveLength(0);
  await search.click();
  await expect(choice).toHaveCount(1);
  expect(queries[0]).toEqual({
    moving_id: previewSchedule, moving_revision: 4, date: "2030-06-04", timezone: "Asia/Seoul",
    start_time: "10:00", end_time: "17:00", duration_minutes: 45,
  });
  await choice.press("Enter");
  await expect(panel).toContainText("변경 전");
  await expect(panel).toContainText("13:45");
  await expect(panel).toContainText("알림 시각을 다시 계산");
  await panel.locator("[data-move-cancel]").click();
  await choice.click();
  await panel.screenshot({ path: testInfo.outputPath("move.png"), animations: "disabled" });
  expect(attempts).toHaveLength(0);
  expect(await page.locator("dialog").evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  let release;
  state.moveGate = new Promise((resolve) => { release = resolve; });
  await confirm.press("Enter");
  await expect(confirm).toBeDisabled();
  await page.keyboard.press("Enter");
  await expect.poll(() => attempts.length).toBe(1);
  release();
  await expect(page.locator("dialog")).toContainText("일정을 옮겼습니다");
  await expect(page.locator("dialog")).toContainText("주간 보고");
  await expect(upcoming).toContainText("방해 금지로 건너뛸 예정");
  expect(attempts).toHaveLength(1);
  expect(attempts[0].headers["if-match"]).toBe('"4"');
  expect(attempts[0].headers["idempotency-key"]).toBeTruthy();
  expect(attempts[0].body).toEqual({ start_at: "2030-06-04T04:00:00Z" });
  expect(state.calls.filter((call) => call.path === "/v1/notify/notifications" && call.query.includes("schedule_id"))).toHaveLength(2);
  await expect(page.locator("[data-clone-schedule]")).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-detail-id]")).toBeVisible();
});

test("reschedule uses the chosen gap again when retrying after a lost response", async ({ page }) => {
  const { panel, choice, queries, search, confirm, state, attempts } = await openMove(page, {}, { buffer_minutes: 20 });
  const gap = panel.locator("[name=buffer_minutes]");
  await expect(gap).toHaveValue("20");
  await search.click();
  await choice.click();
  await expect(panel.locator("[data-move-review]")).toContainText("간격 20분");
  await gap.fill("25");
  await expect(confirm).toBeHidden();
  await search.click();
  await choice.click();
  expect(queries.map((query) => query.buffer_minutes)).toEqual([20, 25]);
  state.moveFailure = "lost";
  await confirm.click();
  await expect(confirm).toHaveText("같은 요청 다시 시도");
  await page.keyboard.press("Escape");
  await page.locator("[data-detail-id]").first().click();
  await panel.locator("summary").click();
  await expect(panel.locator("[data-move-review]")).toContainText("간격 25분");
  state.moveFailure = null;
  await confirm.click();
  await expect(page.locator("dialog")).toContainText("일정을 옮겼습니다");
  expect(attempts[0].headers["idempotency-key"]).toBe(attempts[1].headers["idempotency-key"]);
  expect(attempts.map((req) => req.body)).toEqual([
    { start_at: "2030-06-04T04:00:00Z", buffer_minutes: 25 },
    { start_at: "2030-06-04T04:00:00Z", buffer_minutes: 25 },
  ]);
});

test("reschedule rejects old availability and reuses one key after an uncertain legacy move", async ({ page }) => {
  const { state, panel, attempts, queries, confirm, choice, search, item } = await openMove(page, { end_at: null, timezone: null });
  await expect(panel).toContainText("UTC · 30분");
  state.oldCore = true;
  await search.click();
  await expect(panel).toContainText("조회 조건과 맞지 않는 결과");
  await expect(choice).toHaveCount(0);
  state.oldCore = false;
  await search.click();
  await choice.click();
  expect(queries[1].duration_minutes).toBe(30);
  await expect(panel).toContainText("종료 없음 유지");
  state.moveFailure = "lost";
  await confirm.click();
  await expect(confirm).toHaveText("같은 요청 다시 시도");
  await page.keyboard.press("Escape");
  await page.locator("[data-detail-id]").first().click();
  await panel.locator("summary").click();
  await expect(confirm).toHaveText("같은 요청 다시 시도");
  state.moveFailure = null;
  await confirm.click();
  await expect(page.locator("dialog")).toContainText("일정을 옮겼습니다");
  expect(attempts[0].headers["idempotency-key"]).toEqual(attempts[1].headers["idempotency-key"]);
  expect(attempts[1].body).toEqual({ start_at: "2030-06-04T13:00:00Z" });
  expect(item.end_at).toBeNull();
});

test("reschedule handles concurrent bookings, stale revisions and unsupported moves", async ({ page }) => {
  const { state, item, panel, attempts, search, choice, confirm } = await openMove(page);
  for (const [status, code, message] of [[409, "slot_unavailable", "다른 일정이 생겼습니다"], [422, "move_unchanged", "원래 시각과 같습니다"], [412, "", "일정이 변경되었습니다"]]) {
    state.moveFailure = { status, json: { code } };
    await search.click();
    await choice.click();
    await confirm.click();
    await expect(panel).toContainText(message);
  }
  item.revision = 5;
  await panel.locator("[data-move-refresh]").click();
  await expect(page.locator("dialog")).toContainText("최신 일정을 불러왔습니다");
  await panel.locator("summary").click();
  await expect(panel.locator("[name=start_time]")).toHaveValue("10:00");
  state.moveFailure = { status: 422, json: { code: "move_not_supported" } };
  await search.click();
  await choice.click();
  await confirm.click();
  await expect(panel).toContainText("이 일정은 이동할 수 없습니다");
  expect(attempts.at(-1).headers["if-match"]).toBe('"5"');
});

test("reschedule from a weekly conflict refreshes the chart and list after confirmation", async ({ page }) => {
  const { state, item, panel, search, confirm, choice } = await openMove(page);
  await page.keyboard.press("Escape");
  state.weekReview = (query) => {
    const json = emptyWeek(query);
    if (item.revision === 4) {
      const other = { ...item, id: "655343b3-db55-4476-9dd5-2a711578eb10", title: "다른 일정" };
      Object.assign(json.days.find((day) => day.date === "2030-06-04"), {
        confirmed_count: 2, busy_minutes: 45, overlap_minutes: 45, conflicts: [item, other],
      });
    } else {
      Object.assign(json.days.find((day) => day.date === "2030-06-04"), { confirmed_count: 2, busy_minutes: 90 });
    }
    return { json };
  };
  await navigate(page, "dashboard");
  const chart = page.locator(".week-review");
  await chart.getByRole("button", { name: "주간 보고 일정 상세" }).click();
  await panel.locator("summary").click();
  await expect(panel.locator("[name=start_time]")).toHaveValue("10:00");
  await search.click();
  await choice.click();
  const listCount = () => state.calls.filter((call) => call.path === "/v1/core/schedules" && call.method === "GET").length;
  const baseline = listCount();
  await confirm.click();
  await expect(page.locator("dialog")).toContainText("일정을 옮겼습니다");
  await expect.poll(listCount).toBeGreaterThan(baseline);
  await page.keyboard.press("Escape");
  await expect(chart.locator("[data-detail-id]")).toHaveCount(0);
  await expect(chart).toContainText("1시간 30분");
  await expect(chart).toContainText("그중 겹침 0분");
});

test("reschedule drops stale results and removes an inaccessible schedule", async ({ page }) => {
  const { state, panel, queries, search, confirm, choice } = await openMove(page);
  let release;
  state.searchGate = new Promise((resolve) => { release = resolve; });
  await search.click();
  await expect.poll(() => queries.length).toBe(1);
  await panel.locator("[name=end_time]").fill("16:00");
  await expect(search).toBeEnabled();
  release();
  await expect(choice).toHaveCount(0);
  await search.click();
  await choice.click();
  state.moveFailure = { status: 404, json: { error: "not found" } };
  await confirm.click();
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator('[data-detail-id="' + previewSchedule + '"]')).toHaveCount(0);
});

test("reschedule response after navigation and logout cannot replace the new account", async ({ page }) => {
  const { state, search, choice, confirm, attempts } = await openMove(page);
  await search.click();
  await choice.click();
  let release;
  state.moveGate = new Promise((resolve) => { release = resolve; });
  await confirm.click();
  await expect.poll(() => attempts.length).toBe(1);
  await page.evaluate(() => { location.hash = "dashboard"; });
  await expect(page.locator("dialog")).toHaveCount(0);
  const logout = page.locator("[data-logout]");
  if (!(await logout.isVisible())) await page.locator("button[data-menu-toggle]").first().click();
  await logout.click();
  await expect(page.locator("[data-login-form]")).toBeVisible();
  state.schedules = [];
  await login(page, "second@example.test");
  await expect(page.locator("[data-authenticated]")).toBeVisible();
  const result = page.waitForResponse((response) => response.url().endsWith("/reschedule"));
  release();
  await result;
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator("[data-view]")).not.toContainText("주간 보고");
  expect(attempts).toHaveLength(1);
});

async function quietSettings(page) {
  const state = await mockApi(page);
  const path = apiOrigin + "/v1/notify/preferences/notifications";
  const previews = [];
  const saves = [];
  state.quiet = { start: "22:00", end: "07:00" };
  await page.route(path, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fallback();
    if (request.method() === "PUT") {
      saves.push(request.postDataJSON());
      state.quiet = saves.at(-1).quiet_hours;
    }
    if (state.prefsGate) await state.prefsGate;
    return route.fulfill({ json: { quiet_hours: state.quiet, timezone: state.account.timezone } });
  });
  await page.route(path + "/preview", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fallback();
    expect(request.method()).toBe("POST");
    expect(request.headers().authorization).toBe("Bearer test-access");
    const body = request.postDataJSON();
    previews.push(body);
    const json = {
      view: "quiet_impact", from: "2030-06-01T00:00:00.000Z", to: "2030-07-01T00:00:00.000Z",
      timezone: state.account.timezone, current: state.quiet, proposed: body.quiet_hours, total: 12,
      current_matches: 4, proposed_matches: 7, added: 5, removed: 2, ...state.impact,
    };
    if (state.impactGate) await state.impactGate;
    return route.fulfill(state.previewFailure || { json });
  });
  const form = page.locator("[data-notification-prefs]");
  const open = async () => {
    await page.goto("/");
    await login(page);
    await navigate(page, "settings");
  };
  return {
    open, state, previews, saves, form, start: form.locator("[name=quiet_start]"), end: form.locator("[name=quiet_end]"),
    preview: form.locator("[data-quiet-preview]"), result: form.locator("[data-quiet-impact]"),
  };
}

test("quiet impact compares overnight hours without saving, handles removal and zero notifications", async ({ page }, testInfo) => {
  const { open, state, previews, saves, form, start, end, preview, result } = await quietSettings(page);
  await open();
  await expect(start).toHaveValue("22:00");
  await start.fill("20:00");
  await end.fill("06:00");
  expect(previews).toHaveLength(0);
  await preview.press("Enter");
  await expect(result).toContainText("새로 포함 5건");
  await expect(result).toContainText("제외 2건");
  await expect(result).toContainText("Asia/Seoul");
  await expect(result).toContainText("현재 방해 금지4건");
  await expect(result).toContainText("변경 후 방해 금지7건");
  expect(previews).toEqual([{ quiet_hours: { start: "20:00", end: "06:00" } }]);
  expect(saves).toHaveLength(0);
  expect(state.calls.filter((call) => call.path.startsWith("/v1/notify/") && call.method !== "GET")).toHaveLength(0);
  await page.clock.fastForward(5000);
  await noPageOverflow(page);
  await form.screenshot({ path: testInfo.outputPath("quiet-impact.png"), animations: "disabled" });
  await page.locator("[data-theme-toggle]").first().click();
  await form.screenshot({ path: testInfo.outputPath("quiet-impact-dark.png"), animations: "disabled" });
  await form.locator("[data-quiet-clear]").click();
  await expect(result).toBeEmpty();
  state.impact = { proposed_matches: 0, removed: 4, added: 0 };
  await preview.click();
  await expect(result).toContainText("제외 4건");
  expect(previews.at(-1)).toEqual({ quiet_hours: null });
  state.impact = { total: 0, current_matches: 0, proposed_matches: 0, added: 0, removed: 0 };
  await preview.click();
  await expect(result).toContainText("비교할 Telegram 예약이 없습니다");
  expect(saves).toHaveLength(0);
  await form.locator("[type=submit]").click();
  await expect.poll(() => saves).toEqual([{ quiet_hours: null }]);
  await expect(result).toBeEmpty();
});

test("quiet impact validates input, keeps the draft through late loads and cancels stale comparisons", async ({ page }) => {
  const { open, state, previews, saves, form, start, end, preview, result } = await quietSettings(page);
  let loaded;
  state.prefsGate = new Promise((resolve) => { loaded = resolve; });
  await open();
  await start.fill("20:00");
  await preview.click();
  await expect(result).toContainText("모두 입력");
  await end.fill("20:00");
  await preview.click();
  await expect(result).toContainText("다른 시각");
  expect(previews).toHaveLength(0);
  await end.fill("06:00");
  await end.focus();
  loaded();
  await expect(page.locator("[data-connect-telegram]")).toBeEnabled();
  await expect(start).toHaveValue("20:00");
  await expect(end).toHaveValue("06:00");
  await expect(end).toBeFocused();
  let release;
  state.impactGate = new Promise((resolve) => { release = resolve; });
  await preview.click();
  await expect(preview).toBeDisabled();
  await expect.poll(() => previews.length).toBe(1);
  await end.fill("05:00");
  await expect(result).toBeEmpty();
  release();
  for (const [status, error, message] of [[422, "quiet_preview_limit", "조회 한도"], [503, "quiet_preview_incomplete", "일부 예약"]]) {
    state.previewFailure = { status, json: { error } };
    await preview.click();
    await expect(result).toContainText(message);
  }
  state.previewFailure = null;
  state.impact = { total: 2 };
  await preview.click();
  await expect(result).toContainText("비교 결과를 확인할 수 없습니다");
  await expect(form.locator("[type=submit]")).toBeEnabled();
  expect(saves).toHaveLength(0);
  await expect(end).toHaveValue("05:00");
});

test("quiet impact drops pending results and drafts after logout", async ({ page }) => {
  const { open, state, previews, start, end, preview, result } = await quietSettings(page);
  await open();
  await expect(start).toHaveValue("22:00");
  await start.fill("20:00");
  await end.fill("06:00");
  let release;
  state.impactGate = new Promise((resolve) => { release = resolve; });
  await preview.click();
  await expect.poll(() => previews.length).toBe(1);
  const logout = page.locator("[data-logout]");
  if (!(await logout.isVisible())) await page.locator("button[data-menu-toggle]").first().click();
  await logout.click();
  await expect(page.locator("[data-login-form]")).toBeVisible();
  state.quiet = { start: "21:00", end: "08:00" };
  await login(page, "second@example.test");
  await expect(start).toHaveValue("21:00");
  release();
  await expect(end).toHaveValue("08:00");
  await expect(result).toBeEmpty();
  await expect(preview).toBeEnabled();
});
