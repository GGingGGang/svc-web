const defaultConfig = {
  serviceName: "web",
  version: "dev",
  authBasePath: "https://api.ggang.cloud/v1/auth",
  scheduleBasePath: "https://api.ggang.cloud/v1/core",
  notifyBasePath: "https://api.ggang.cloud/v1/notify",
};

const accessTokenKey = "svc-web.access-token";
const refreshTokenKey = "svc-web.refresh-token";
const expiresAtKey = "svc-web.access-expires-at";

export function readConfig(source = globalThis.window?.appConfig) {
  return { ...defaultConfig, ...(source ?? {}) };
}

export function authUrl(config, path) {
  return `${config.authBasePath.replace(/\/+$/, "")}${path}`;
}

export function getBrowserTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function errorMessage(status, payload) {
  const messages = {
    account_locked: "이 계정은 잠겨 있습니다.",
    email_already_registered: "이미 등록된 이메일입니다.",
    invalid_credentials: "이메일 또는 비밀번호를 확인하세요.",
    invalid_refresh_token: "로그인 정보가 만료되었습니다. 다시 로그인하세요.",
    rate_limited: "로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요.",
    refresh_reuse_detected: "로그인 정보가 만료되었습니다. 다시 로그인하세요.",
  };
  return (
    messages[payload?.error] ?? `요청을 완료하지 못했습니다. (HTTP ${status})`
  );
}

async function safeJson(response) {
  return response.json().catch(() => ({}));
}

function responseRequestId(response) {
  return ["X-Error-ID", "X-Request-ID"].map((name) => response.headers.get(name)).find((id) => /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(id || "")) || null;
}

export class AuthClient {
  constructor({
    config,
    storage = globalThis.sessionStorage,
    fetchImpl = globalThis.fetch?.bind(globalThis),
    onSessionExpired,
  } = {}) {
    this.config = config ?? readConfig();
    this.storage = storage;
    this.fetchImpl = fetchImpl;
    this.onSessionExpired = onSessionExpired;
    this.sessionVersion = 0;
  }

  hasSession() {
    return Boolean(this.storage?.getItem(refreshTokenKey));
  }
  getAccessToken() {
    return this.storage?.getItem(accessTokenKey) ?? null;
  }
  getAccessExpiresAt() {
    return Number(this.storage?.getItem(expiresAtKey) ?? 0);
  }

  clear() {
    this.sessionVersion++;
    this.refreshPromise = null;
    this.storage?.removeItem(accessTokenKey);
    this.storage?.removeItem(refreshTokenKey);
    this.storage?.removeItem(expiresAtKey);
  }

  saveTokenPair(payload) {
    if (
      !payload?.access_token ||
      !payload?.refresh_token ||
      !Number.isFinite(payload.expires_in)
    ) {
      throw new Error("Invalid token response");
    }
    this.storage?.setItem(accessTokenKey, payload.access_token);
    this.storage?.setItem(refreshTokenKey, payload.refresh_token);
    this.storage?.setItem(
      expiresAtKey,
      String(Date.now() + payload.expires_in * 1000),
    );
  }

  async request(path, body) {
    let response;
    try {
      response = await this.fetchImpl(authUrl(this.config, path), {
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error("인증 요청 결과를 확인할 수 없습니다. 연결을 확인하고 다시 시도하세요.");
    }
    const payload = await safeJson(response);
    if (!response.ok) {
      const requestId = responseRequestId(response);
      const error = new Error(`${errorMessage(response.status, payload)}${requestId ? ` 오류 ID: ${requestId}` : ""}`);
      error.status = response.status;
      error.requestId = requestId;
      if (path === "/register" && response.status === 400) error.serverMessage = payload?.message;
      throw error;
    }
    return payload;
  }

  async sessionRequest(path, method = "GET", body, extraHeaders = {}) {
    const accessToken = this.getAccessToken();
    const version = this.sessionVersion;
    if (!accessToken) throw new Error("로그인이 필요합니다.");
    const send = (token) => this.fetchImpl(authUrl(this.config, path), {
      method,
      signal: AbortSignal.timeout(15000),
      headers: { Accept: "application/json", Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...extraHeaders },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let response;
    try {
      response = await send(accessToken);
      // Password checks can also return 401. Only automatically repeat reads.
      if (method === "GET" && response.status === 401 && this.sessionVersion === version && this.hasSession()) {
        if (this.getAccessToken() === accessToken) await this.refresh();
        const renewed = this.getAccessToken();
        if (renewed && this.sessionVersion === version) response = await send(renewed);
      }
    } catch {
      throw new Error("세션 요청 결과를 확인할 수 없습니다. 연결을 확인하고 다시 시도하세요.");
    }
    const payload = await safeJson(response);
    if (this.sessionVersion !== version) throw new Error("로그인한 계정이 변경되었습니다.");
    if (!response.ok) {
      const error = new Error(`세션 요청을 완료하지 못했습니다. (HTTP ${response.status})`);
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  listSessions() {
    return this.sessionRequest("/sessions");
  }

  setSessionLabel(familyId, label) {
    return this.sessionRequest(`/sessions/${encodeURIComponent(familyId)}`, "PATCH", { label });
  }

  deleteSession(familyId) {
    return this.sessionRequest(`/sessions/${encodeURIComponent(familyId)}`, "DELETE");
  }

  revokeOtherSessions() {
    return this.sessionRequest("/sessions/revoke-others", "POST", {});
  }

  getAccount() {
    return this.sessionRequest("/account");
  }

  getPlanningDefaults() {
    return this.sessionRequest("/account/planning");
  }

  savePlanningDefaults({ start_time, end_time, duration_minutes, weekdays, buffer_minutes }, version) {
    return this.sessionRequest("/account/planning", "PUT", {
      start_time, end_time, duration_minutes, weekdays, buffer_minutes, if_version: version,
    });
  }

  resetPlanningDefaults(version) {
    return this.sessionRequest("/account/planning", "PUT", { reset: true, if_version: version });
  }

  updateAccount(fields) {
    return this.sessionRequest("/account", "PATCH", fields);
  }

  changePassword(fields) {
    return this.sessionRequest("/password/change", "POST", fields);
  }

  requestEmailVerification(email) { return this.request("/email/verification/request", { email }); }
  confirmEmailVerification(token) { return this.request("/email/verification/confirm", { token }); }
  requestPasswordReset(email) { return this.request("/password/reset/request", { email }); }
  resetPassword(token, new_password) { return this.request("/password/reset", { token, new_password }); }
  requestEmailChange(fields) { return this.sessionRequest("/account/email-change", "POST", fields); }
  deleteAccount(current_password) { return this.sessionRequest("/account", "DELETE", { current_password, confirm: true }); }
  deleteUnverifiedAccount(fields) { return this.request("/account/deletion/unverified", { ...fields, confirm: true }); }
  async getDeletionStatus(receipt) {
    let response;
    try { response = await this.fetchImpl(authUrl(this.config, "/account/deletion"), { method: "GET", signal: AbortSignal.timeout(15000), headers: { Accept: "application/json", "X-Deletion-Receipt": receipt } }); }
    catch { throw new Error("삭제 진행 상태를 확인할 수 없습니다. 연결을 확인하고 다시 시도하세요."); }
    const payload = await safeJson(response);
    if (!response.ok) { const error = new Error(response.status === 404 ? "삭제 영수증을 확인할 수 없습니다." : `삭제 진행 상태 요청이 실패했습니다. (HTTP ${response.status})`); error.status = response.status; throw error; }
    return payload;
  }

  async register(fields) {
    return this.request("/register", fields);
  }

  async login(credentials) {
    const version = this.sessionVersion;
    const pair = await this.request("/login", credentials);
    if (version !== this.sessionVersion) throw new Error("로그인 상태가 변경되었습니다.");
    this.saveTokenPair(pair);
    this.sessionVersion++;
    return pair;
  }

  refresh() {
    if (this.refreshPromise) return this.refreshPromise;
    const refreshToken = this.storage?.getItem(refreshTokenKey);
    if (!refreshToken) return Promise.resolve(null);
    const sessionVersion = this.sessionVersion;
    const pending = this.request("/refresh", { refresh_token: refreshToken })
      .then((pair) => {
        if (this.sessionVersion !== sessionVersion || this.storage?.getItem(refreshTokenKey) !== refreshToken) return null;
        this.saveTokenPair(pair);
        return pair;
      })
      .catch((error) => {
        if (this.sessionVersion !== sessionVersion || this.storage?.getItem(refreshTokenKey) !== refreshToken) throw error;
        this.clear();
        this.onSessionExpired?.();
        throw error.status === 401 ? error : new Error("로그인 갱신 결과를 확인할 수 없습니다. 다시 로그인하세요.");
      });
    const tracked = pending.finally(() => {
      if (this.refreshPromise === tracked) this.refreshPromise = null;
    });
    this.refreshPromise = tracked;
    return this.refreshPromise;
  }

  async logout() {
    const refreshToken = this.storage?.getItem(refreshTokenKey);
    this.clear();
    if (refreshToken)
      await this.request("/logout", { refresh_token: refreshToken });
  }
}

function matchesCalendarSource(content, source) {
  const lines = content.replace(/\r?\n[ \t]/g, "").trimEnd().split(/\r?\n/);
  if (lines[0] !== "BEGIN:VCALENDAR" || lines.at(-1) !== "END:VCALENDAR") return false;
  const markers = lines.filter((line) => /^X-PLANNED-SOURCE[:;]/i.test(line));
  if (markers.length !== 1 || markers[0] !== `X-PLANNED-SOURCE:${source}`) return false;
  const firstComponent = lines.findIndex((line, index) => index > 0 && /^(BEGIN|END):/i.test(line));
  return lines.indexOf(markers[0]) < firstComponent;
}

export class ScheduleClient {
  constructor({
    config,
    authClient,
    fetchImpl = globalThis.fetch?.bind(globalThis),
  } = {}) {
    this.config = config ?? readConfig();
    this.authClient = authClient;
    this.fetchImpl = fetchImpl;
  }

  url(path = "") {
    return `${this.config.scheduleBasePath.replace(/\/+$/, "")}/schedules${path}`;
  }

  async request(path = "", options = {}) {
    const token = this.authClient?.getAccessToken();
    const sessionVersion = this.authClient?.sessionVersion;
    if (!token) throw new Error("Sign in is required to load schedules.");
    const signal = options.signal ?? AbortSignal.timeout(15000);
    const send = (accessToken) => this.fetchImpl(this.url(path), {
      ...options,
      signal,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
        ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
    });
    let response = await send(token);
    if (response.status === 401 && this.authClient?.hasSession?.() && this.authClient.sessionVersion === sessionVersion) {
      if (this.authClient.getAccessToken() === token) await this.authClient.refresh();
      const renewedToken = this.authClient.getAccessToken();
      if (renewedToken && this.authClient.sessionVersion === sessionVersion) response = await send(renewedToken);
    }
    if (!response.ok) {
      const error = new Error(
        `Schedule request failed (HTTP ${response.status})`,
      );
      error.status = response.status;
      const failure = await safeJson(response);
      error.code = failure?.code ?? failure?.error;
      error.requestId = responseRequestId(response);
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  async list({ from, to, status } = {}) {
    const today = new Date();
    const midnight = (offset) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).toISOString();
    const range = { from: from ?? midnight(-180), to: to ?? midnight(181), status, limit: 100 };
    const sessionVersion = this.authClient?.sessionVersion;
    const items = [];
    const cursors = new Set();
    let cursor;
    do {
      const page = await this.listPage({ ...range, cursor });
      if (this.authClient?.sessionVersion !== sessionVersion) throw new Error("Session changed during schedule lookup.");
      items.push(...page.schedules);
      cursor = page.nextCursor;
      if (cursor && cursors.has(cursor)) throw new Error("Repeated schedule page cursor.");
      cursors.add(cursor);
    } while (cursor);
    return items;
  }

  weekReview(fromDate, timezone, signal) {
    const query = new URLSearchParams({ from_date: fromDate, timezone });
    return this.request(`/week-review?${query}`, { signal });
  }

  availability({ date, timezone, start_time, end_time, duration_minutes, moving_id, moving_revision, buffer_minutes, weekdays }, signal) {
    const query = new URLSearchParams({ date, timezone, start_time, end_time, duration_minutes });
    if (buffer_minutes !== undefined) {
      if (!Number.isInteger(buffer_minutes) || buffer_minutes < 0 || buffer_minutes > 120) throw new Error("Invalid schedule buffer");
      query.set("buffer_minutes", buffer_minutes);
    }
    if (weekdays !== undefined) {
      if (moving_id !== undefined || moving_revision !== undefined || !Array.isArray(weekdays)
          || !weekdays.length || weekdays.length > 7 || !weekdays.every((day, index) =>
            Number.isInteger(day) && day > (weekdays[index - 1] ?? 0) && day <= 7)) {
        throw new Error("Invalid availability weekdays");
      }
      query.set("weekdays", weekdays.join(","));
      return this.request(`/availability/week?${query}`, { signal });
    }
    if (moving_id !== undefined || moving_revision !== undefined) {
      if (!moving_id || !Number.isSafeInteger(moving_revision) || moving_revision < 1) throw new Error("Invalid moving schedule");
      query.set("moving_id", moving_id);
      query.set("moving_revision", moving_revision);
    }
    return this.request(`/availability?${query}`, { signal });
  }

  reschedule(id, startAt, revision, key, bufferMinutes = 0) {
    if (!key || !Number.isSafeInteger(revision) || revision < 1) throw new Error("Invalid reschedule request");
    if (!Number.isInteger(bufferMinutes) || bufferMinutes < 0 || bufferMinutes > 120) throw new Error("Invalid schedule buffer");
    return this.request(`/${encodeURIComponent(id)}/reschedule`, {
      method: "POST",
      body: JSON.stringify({ start_at: startAt, buffer_minutes: bufferMinutes || undefined }),
      headers: { "If-Match": `"${revision}"`, "Idempotency-Key": key },
    });
  }

  listPage({ from, to, status, source, q, timezone, cursor, limit = 20 } = {}) {
    const query = new URLSearchParams({ from, to, limit: String(limit) });
    if (source) query.set("source", source);
    if (status) query.set("status", status);
    if (q) query.set("q", q);
    if (timezone) query.set("timezone", timezone);
    if (cursor) query.set("cursor", cursor);
    return this.request(`?${query}`).then((payload) => {
      if (source && (!Array.isArray(payload?.schedules) || payload.schedules.some((item) => item?.source !== source))) {
        throw new Error("출처별 조회 결과를 확인할 수 없습니다.", { cause: "source_mismatch" });
      }
      return { schedules: payload.schedules ?? [], nextCursor: payload.next_cursor ?? null };
    });
  }

  get(id) {
    return this.request(`/${encodeURIComponent(id)}`);
  }

  addReminder(id, reminder) {
    return this.request(`/${encodeURIComponent(id)}/reminders`, {
      method: "POST",
      body: JSON.stringify(reminder),
    });
  }

  deleteReminder(id, reminderId) {
    return this.request(`/${encodeURIComponent(id)}/reminders/${encodeURIComponent(reminderId)}`, { method: "DELETE" });
  }

  create(schedule, idempotencyKey) {
    return this.request("", {
      method: "POST",
      body: JSON.stringify(schedule),
      ...(idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : {}),
    });
  }

  extract({ text, now, timezone, apiKey, signal }) {
    return this.request("/extract", {
      method: "POST",
      body: JSON.stringify({ text, now, timezone }),
      signal,
      ...(apiKey ? { headers: { "X-Gemini-Key": apiKey } } : {}),
    });
  }

  previewRecurrence(schedule) {
    return this.request("/recurrence/preview", { method: "POST", body: JSON.stringify(schedule) });
  }

  update(id, changes, idempotencyKey, revision) {
    return this.request(`/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(changes),
      headers: { ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}), ...(Number.isInteger(revision) ? { "If-Match": `"${revision}"` } : {}) },
    });
  }

  deleteSeriesOccurrence(id, idempotencyKey, revision, scope = "this") {
    return this.request(`/${encodeURIComponent(id)}?scope=${encodeURIComponent(scope)}`, { method: "DELETE", headers: { "Idempotency-Key": idempotencyKey, ...(Number.isInteger(revision) ? { "If-Match": `"${revision}"` } : {}) } });
  }

  async exportICS({ from, to, source, timezone }) {
    const token = this.authClient?.getAccessToken();
    const sessionVersion = this.authClient?.sessionVersion;
    if (!token) throw new Error("Sign in is required to export schedules.");
    const query = new URLSearchParams({ from, to });
    if (timezone) query.set("timezone", timezone);
    if (source) query.set("source", source);
    const url = `${this.config.scheduleBasePath.replace(/\/+$/, "")}/schedules.ics?${query}`;
    let response = await this.fetchImpl(url, { headers: { Accept: "text/calendar", Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (response.status === 401 && this.authClient?.hasSession?.() && this.authClient.sessionVersion === sessionVersion) { await this.authClient.refresh(); const renewed = this.authClient.getAccessToken(); if (renewed && this.authClient.sessionVersion === sessionVersion) response = await this.fetchImpl(url, { headers: { Accept: "text/calendar", Authorization: `Bearer ${renewed}` }, signal: AbortSignal.timeout(15000) }); }
    if (this.authClient?.sessionVersion !== sessionVersion) throw new Error("The active session changed before export finished.");
    if (!response.ok) throw Object.assign(new Error(`Schedule export failed (HTTP ${response.status})`), { status: response.status, code: (await safeJson(response)).error, requestId: responseRequestId(response) });
    const content = await response.text();
    if (source && !matchesCalendarSource(content, source)) {
      throw new Error("선택한 출처의 일정만 포함됐는지 확인할 수 없어 다운로드를 중단했습니다.", { cause: "source_mismatch" });
    }
    return content;
  }

  importPreview(file) {
    const form = new FormData();
    form.set("file", file);
    return this.request("/import/preview", { method: "POST", body: form });
  }

  confirmImport(previewId, itemIds, idempotencyKey) {
    return this.request("/import/confirm", { method: "POST", body: JSON.stringify({ preview_id: previewId, item_ids: itemIds }), headers: { "Idempotency-Key": idempotencyKey } });
  }

  delete(id, idempotencyKey) {
    return this.request(`/${encodeURIComponent(id)}`, {
      method: "DELETE",
      ...(idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : {}),
    });
  }

  deleteMany(ids, idempotencyKey) {
    return this.request("/bulk-delete", { method: "POST", body: JSON.stringify({ ids }), headers: { "Idempotency-Key": idempotencyKey } });
  }

  clone(id, overrides = {}, idempotencyKey) {
    return this.request(`/${encodeURIComponent(id)}/clone`, { method: "POST", body: JSON.stringify(overrides), ...(idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : {}) });
  }
}

export class NotifyClient {
  constructor({ authClient, fetchImpl = globalThis.fetch?.bind(globalThis), basePath = "/api/notify" } = {}) {
    this.authClient = authClient;
    this.fetchImpl = fetchImpl;
    this.basePath = basePath.replace(/\/+$/, "");
  }
  async request(path, { method = "GET", body, headers = {}, signal } = {}) {
    const token = this.authClient?.getAccessToken();
    const version = this.authClient?.sessionVersion;
    if (!token) throw new Error("로그인이 필요합니다.");
    const send = (access) => this.fetchImpl(`${this.basePath}${path}`, { method, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000), headers: { Accept: "application/json", Authorization: `Bearer ${access}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    let response = await send(token);
    if (response.status === 401 && this.authClient.sessionVersion === version && this.authClient.hasSession()) {
      if (this.authClient.getAccessToken() === token) await this.authClient.refresh();
      const refreshed = this.authClient.getAccessToken();
      if (refreshed && this.authClient.sessionVersion === version) response = await send(refreshed);
    }
    if (!response.ok) { const payload = await safeJson(response); const error = new Error(`\uC54C\uB9BC \uC694\uCCAD\uC774 \uC2E4\uD328\uD588\uC2B5\uB2C8\uB2E4. (HTTP ${response.status})`); error.status = response.status; if (typeof payload?.error === "string") error.code = payload.error; throw error; }
    return response.status === 204 ? null : safeJson(response);
  }
  listChannels() { return this.request("/channels"); }
  capabilities() { return this.request("/capabilities"); }
  connectTelegram() { return this.request("/channels/telegram/connect", { method: "POST", body: {} }); }
  setConsent(id, enabled) { return this.request(`/channels/${encodeURIComponent(id)}/consent`, { method: "PATCH", body: { enabled } }); }
  removeChannel(id) { return this.request(`/channels/${encodeURIComponent(id)}`, { method: "DELETE" }); }
  getPreferences() { return this.request("/preferences/notifications"); }
  async previewPreferences({ quiet_hours }, signal) {
    if (!validQuietHours(quiet_hours)) throw new Error("방해 금지 시작과 종료 시간을 확인하세요.");
    const result = await this.request("/preferences/notifications/preview", { method: "POST", body: { quiet_hours }, signal });
    return validateQuietImpact(result, quiet_hours);
  }
  setPreferences(fields) { return this.request("/preferences/notifications", { method: "PUT", body: fields }); }
  sendTest(channel_id, idempotencyKey) { return this.request("/notifications/test", { method: "POST", body: { channel_id }, headers: { "Idempotency-Key": idempotencyKey } }); }
  history(from, to, scheduleId) {
    const query = new URLSearchParams({ from, to });
    if (scheduleId !== undefined) query.set("schedule_id", scheduleId);
    return this.request(`/notifications?${query}`);
  }
  async recent(scheduleId, position) {
    const version = this.authClient?.sessionVersion;
    const query = new URLSearchParams({ view: "recent", days: "30", limit: "100" });
    if (scheduleId !== undefined) query.set("schedule_id", scheduleId);
    if (position) query.set("cursor", position.cursor);
    let result;
    try {
      result = await this.request(`/notifications?${query}`);
    } catch (error) {
      // During a rolling update only the previous notify version rejects this
      // view as an invalid upcoming query. Never downgrade an incomplete page.
      if (position || version !== this.authClient?.sessionVersion
          || error.status !== 400 || error.code !== "invalid_upcoming_query") throw error;
      const now = new Date();
      result = await this.history(new Date(now.getTime() - 30 * 86400000).toISOString(), now.toISOString(), scheduleId);
      if (!result || version !== this.authClient?.sessionVersion || result.view !== undefined
          || result.schedule_id !== scheduleId || !Array.isArray(result.notifications)
          || result.notifications.length > 100 || result.notifications.some(row => !row || typeof row !== "object"
            || (scheduleId !== undefined && (row.schedule_id !== scheduleId || row.is_test)))) {
        throw new Error("알림 기록의 조회 범위를 확인할 수 없습니다.", { cause: "invalid_history" });
      }
      return { schedule_id: scheduleId, notifications: result.notifications };
    }
    if (version !== this.authClient?.sessionVersion) throw new Error("로그인 상태가 변경됐습니다.");
    return validateNotificationPage(result, "recent", scheduleId, position);
  }
  async upcoming(scheduleId, position) {
    const query = new URLSearchParams({ view: "upcoming", days: "30", limit: "100" });
    if (scheduleId !== undefined) query.set("schedule_id", scheduleId);
    if (position) query.set("cursor", position.cursor);
    const result = await this.request(`/notifications?${query}`);
    return validateNotificationPage(result, "upcoming", scheduleId, position);
  }
}

function validQuietHours(value) {
  const time = (text) => typeof text === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text);
  return value === null || (typeof value === "object" && Object.keys(value).length === 2
    && time(value.start) && time(value.end) && value.start !== value.end);
}

function validateQuietImpact(result, requested) {
  const invalid = () => { throw new Error("방해 금지 비교 결과를 확인할 수 없습니다.", { cause: "invalid_impact" }); };
  const instant = (value) => {
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) invalid();
    return Date.parse(value);
  };
  const same = (a, b) => a?.start === b?.start && a?.end === b?.end;
  if (result?.view !== "quiet_impact" || !validQuietHours(result.current) || !validQuietHours(result.proposed)
      || !same(result.proposed, requested) || instant(result.to) - instant(result.from) !== 30 * 86400000
      || typeof result.timezone !== "string" || !result.timezone || /^[+-]/.test(result.timezone)) invalid();
  try { new Intl.DateTimeFormat("ko-KR", { timeZone: result.timezone }); } catch { invalid(); }
  const { total, current_matches: before, proposed_matches: after, added, removed } = result;
  // The unchanged intersection is the same on both sides, including when quiet hours are disabled.
  if (![total, before, after, added, removed].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= total)
      || added > after || removed > before || added > total - before || before - removed !== after - added
      || (result.current === null && before !== 0) || (result.proposed === null && after !== 0)
      || (same(result.current, result.proposed) && (added || removed))) invalid();
  return result;
}

// Old notify versions may return a successful history response for an unfamiliar view.
// Only display a preview when the response confirms the requested window and scope.
function validateNotificationPage(result, view, scheduleId, position) {
  const recent = view === "recent";
  const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  const invalid = () => {
    throw new Error(recent ? "알림 기록의 조회 범위와 내용을 확인할 수 없습니다." : "예정 알림의 조회 범위와 내용을 확인할 수 없습니다.",
      { cause: recent ? "invalid_history" : "invalid_upcoming" });
  };
  const instant = (value) => {
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) invalid();
    return Date.parse(value);
  };
  if (result?.view !== view || result.schedule_id !== scheduleId || typeof result.has_more !== "boolean"
      || (recent && (result.has_more ? result.next_cursor == null : result.next_cursor !== null))
      || !Array.isArray(result.notifications) || result.notifications.length > 100
      || (result.has_more && result.notifications.length !== 100)
      || (result.has_more && result.next_cursor === null)
      || (result.next_cursor != null && (!result.has_more || typeof result.next_cursor !== "string"
        || !/^[A-Za-z0-9_-]{16,512}$/.test(result.next_cursor)))
      || typeof result.timezone !== "string" || !result.timezone.trim()) invalid();
  if (position && (result.from !== position.from || result.to !== position.to
      || result.timezone !== position.timezone || result.next_cursor === position.cursor)) invalid();
  try { new Intl.DateTimeFormat("ko-KR", { timeZone: result.timezone }); } catch { invalid(); }
  const start = instant(result.from);
  const end = instant(result.to);
  if (end - start !== 30 * 86400000) invalid();
  const seen = new Set(position ? [position.dispatch_id] : []);
  let last = position;
  for (const row of result.notifications) {
    if (!row || typeof row.dispatch_id !== "string" || !uuid.test(row.dispatch_id) || seen.has(row.dispatch_id)
        || typeof row.id !== "string" || !uuid.test(row.id)
        || (row.schedule_id !== undefined && (typeof row.schedule_id !== "string" || !uuid.test(row.schedule_id)))
        || (scheduleId !== undefined && row.schedule_id !== scheduleId)
        || !["telegram", "push", "email"].includes(row.channel)) invalid();
    if (recent) {
      if (typeof row.is_test !== "boolean" || (row.is_test && row.schedule_id !== undefined)
          || !["pending", "processing", "sent", "failed", "unknown", "skipped", "cancelled"].includes(row.status)
          || !Number.isSafeInteger(row.attempt_count) || row.attempt_count < 0
          || (row.reason_code !== null && (typeof row.reason_code !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(row.reason_code)))) invalid();
      if (row.created_at !== null) instant(row.created_at);
      if (row.scheduled_at !== null) instant(row.scheduled_at);
      const timestamp = row.scheduled_at ?? row.created_at;
      const at = instant(timestamp);
      if (at < start || at >= end || (last && (timestamp > last.scheduled_at
          || (timestamp === last.scheduled_at && row.dispatch_id >= last.dispatch_id)))) invalid();
      last = { scheduled_at: timestamp, dispatch_id: row.dispatch_id };
      seen.add(row.dispatch_id);
      continue;
    }
    if (row.schedule_id === undefined || row.id !== row.dispatch_id || row.status !== "pending"
        || row.is_test !== false || typeof row.quiet_hours_match !== "boolean") invalid();
    if (row.delivery_hint !== undefined && (
      !["channel_unavailable", "not_connected", "no_consent", "quiet_hours", "eligible"].includes(row.delivery_hint)
      || (row.channel !== "telegram" && row.delivery_hint !== "channel_unavailable")
      || (row.delivery_hint === "quiet_hours" && !row.quiet_hours_match)
      || (row.delivery_hint === "eligible" && row.quiet_hours_match)
    )) invalid();
    const at = instant(row.scheduled_at);
    if (at < start || at >= end || (last && (row.scheduled_at < last.scheduled_at
        || (row.scheduled_at === last.scheduled_at && row.dispatch_id <= last.dispatch_id)))) invalid();
    last = row;
    seen.add(row.dispatch_id);
  }
  return result;
}

export async function fetchJson(path, fallback) {
  try {
    const response = await fetch(path, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } catch (error) {
    return {
      ...fallback,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function getServiceHealth() {
  return fetchJson("/readyz", { status: "unreachable" });
}

export function statusText(payload) {
  return payload?.status ?? "unknown";
}
