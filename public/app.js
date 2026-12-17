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
  } = {}) {
    this.config = config ?? readConfig();
    this.storage = storage;
    this.fetchImpl = fetchImpl;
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
    if (!accessToken) throw new Error("로그인이 필요합니다.");
    let response;
    try {
      response = await this.fetchImpl(authUrl(this.config, path), {
        method,
        signal: AbortSignal.timeout(15000),
        headers: { Accept: "application/json", Authorization: `Bearer ${accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}), ...extraHeaders },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new Error("세션 요청 결과를 확인할 수 없습니다. 연결을 확인하고 다시 시도하세요.");
    }
    const payload = await safeJson(response);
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

  deleteSession(familyId) {
    return this.sessionRequest(`/sessions/${encodeURIComponent(familyId)}`, "DELETE");
  }

  revokeOtherSessions() {
    return this.sessionRequest("/sessions/revoke-others", "POST", {});
  }

  getAccount() {
    return this.sessionRequest("/account");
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
    const pair = await this.request("/login", credentials);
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
      error.code = (await safeJson(response)).error;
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
  async request(path, { method = "GET", body, headers = {} } = {}) {
    const token = this.authClient?.getAccessToken();
    const version = this.authClient?.sessionVersion;
    if (!token) throw new Error("로그인이 필요합니다.");
    const send = (access) => this.fetchImpl(`${this.basePath}${path}`, { method, signal: AbortSignal.timeout(15000), headers: { Accept: "application/json", Authorization: `Bearer ${access}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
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
  setPreferences(fields) { return this.request("/preferences/notifications", { method: "PUT", body: fields }); }
  sendTest(channel_id, idempotencyKey) { return this.request("/notifications/test", { method: "POST", body: { channel_id }, headers: { "Idempotency-Key": idempotencyKey } }); }
  history(from, to, scheduleId) {
    const query = new URLSearchParams({ from, to });
    if (scheduleId !== undefined) query.set("schedule_id", scheduleId);
    return this.request(`/notifications?${query}`);
  }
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
