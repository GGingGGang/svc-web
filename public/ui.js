import {
  AuthClient,
  NotifyClient,
  ScheduleClient,
  getBrowserTimezone,
  getServiceHealth,
  readConfig,
  statusText,
} from "./app.js?v=dev";
import { availabilityPanel, orderedFoldTimes } from "./availability.js?v=dev";
import { weekReviewPanel } from "./week-review.js?v=dev";
import { importPanel } from "./import-preview.js?v=dev";
import { reschedulePanel } from "./reschedule.js?v=dev";

const icon = (path) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
const escapeHtml = (value = "") =>
  String(value).replace(
    /[&<>"]/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char],
  );
let displayTimezone = getBrowserTimezone();
const displayZones = [...new Set([getBrowserTimezone(), "UTC", "Asia/Seoul", "America/New_York", "Europe/London"])];

const displayPrefs = (() => {
  try { return { dateStyle: "short", hourCycle: "12", weekStart: "1", ...JSON.parse(localStorage.getItem("svc-web.display") || "{}") }; }
  catch { return { dateStyle: "short", hourCycle: "12", weekStart: "1" }; }
})();
function scheduleDate(schedule) {
  return new Intl.DateTimeFormat("ko-KR", {
    month: "short",
    day: "numeric",
    year: displayPrefs.dateStyle === "year" ? "numeric" : undefined,
    timeZone: displayTimezone,
  }).format(new Date(schedule.start_at));
}
function scheduleTime(schedule) {
  return schedule.all_day
    ? "하루 종일"
    : new Intl.DateTimeFormat("ko-KR", {
        hour: "numeric",
        minute: "2-digit",
        hour12: displayPrefs.hourCycle === "12",
        timeZone: displayTimezone,
      }).format(new Date(schedule.start_at));
}
function localDateTime(value) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
function localDateTimeInZone(value, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(value));
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`;
}
function isValidTimezone(value) {
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(); return true; }
  catch { return false; }
}
function scheduleErrors(values) {
  // Keep local form comparisons independent of the browser's own DST transitions.
  const parse = (value) => Date.parse(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) ? value + "Z" : value);
  const start = parse(values.start_at);
  const end = values.end_at ? parse(values.end_at) : null;
  const ordered = !values.all_day && (values.start_fold || values.end_fold) ? orderedFoldTimes(values) : end > start;
  const minutes = values.reminder_minutes;
  return {
    title: !values.title?.trim() ? "제목을 입력하세요." : [...values.title].length > 255 ? "제목은 255자 이하여야 합니다." : "",
    start_at: !values.start_at || Number.isNaN(start) ? "올바른 시작 시간을 입력하세요." : "",
    end_at: values.end_at && !ordered ? "종료 시간은 시작보다 늦어야 합니다." : "",
    timezone: !values.timezone || [...values.timezone].length > 64 || !isValidTimezone(values.timezone) ? "올바른 IANA 시간대를 입력하세요." : "",
    location: [...(values.location || "")].length > 255 ? "장소는 255자 이하여야 합니다." : "",
    description: [...(values.description || "")].length > 10000 ? "설명은 10,000자 이하여야 합니다." : "",
    ...(minutes === undefined ? {} : { reminder_minutes: minutes && (!Number.isInteger(Number(minutes)) || Number(minutes) < 0 || Number(minutes) > 10080) ? "리마인더는 0~10,080분 사이로 입력하세요." : "" }),
  };
}
function candidateError(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "AI 후보 형식이 올바르지 않습니다. 내용을 직접 확인·수정하세요.";
  if (typeof data.title !== "string" || typeof data.start_at !== "string" || (data.end_at != null && typeof data.end_at !== "string") || (data.location != null && typeof data.location !== "string") || (data.description != null && typeof data.description !== "string") || (data.all_day != null && typeof data.all_day !== "boolean") || (data.needs_confirmation != null && typeof data.needs_confirmation !== "boolean") || (data.issues != null && (!Array.isArray(data.issues) || data.issues.some((issue) => typeof issue !== "string")))) return "AI 후보 필드 형식이 올바르지 않습니다. 내용을 직접 확인·수정하세요.";
  return Object.values(scheduleErrors(data)).find(Boolean) || "";
}
function emptyMarkup() {
  return `<div class="empty"><strong>아직 일정이 없습니다.</strong><span>첫 일정을 추가하면 여기에서 확인할 수 있어요.</span></div>`;
}
function loadingMarkup() {
  return `<div class="loading"><span class="spinner"></span><div>일정을 불러오는 중입니다.</div></div>`;
}
function errorMarkup(message) {
  return `<div class="api-error"><p>${escapeHtml(message)}</p><button class="btn btn-secondary" type="button" data-reload>다시 시도</button></div>`;
}
function withRequestId(error, message) {
  return `${message}${error.requestId && !message.includes("오류 ID:") ? ` 오류 ID: ${error.requestId}` : ""}`;
}
function scheduleFailure(error, action) {
  const reason = error.status === 401 ? "로그인이 만료되었습니다. 다시 로그인하세요." : error.status === 403 ? "이 일정에 접근할 권한이 없습니다. 목록을 새로고침하세요." : error.status === 429 ? "요청이 너무 많습니다. 잠시 후 다시 시도하세요." : error.status >= 500 ? "서버에 문제가 생겼습니다. 잠시 후 다시 시도하세요." : error.status ? "입력값이나 요청 상태를 확인하세요." : "통신이 끊겼습니다. 연결을 확인하고 다시 시도하세요.";
  return withRequestId(error, `${action} ${reason}`);
}
function icsImportFailure(error, action) {
  if (error.status === 410) return "\uBBF8\uB9AC\uBCF4\uAE30\uAC00 \uB9CC\uB8CC\uB418\uC5C8\uAC70\uB098 \uC0AC\uC6A9\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4. \uD30C\uC77C\uC744 \uB2E4\uC2DC \uC62C\uB824 \uC8FC\uC138\uC694.";
  if (error.status === 413) return "\uD30C\uC77C\uC740 1 MiB, \uC77C\uC815\uC740 100\uAC1C\uAE4C\uC9C0 \uAC00\uC838\uC62C \uC218 \uC788\uC2B5\uB2C8\uB2E4.";
  if (error.status === 409) return "\uC120\uD0DD\uD55C \uC77C\uC815 \uC911 \uAC00\uC838\uC62C \uC218 \uC5C6\uB294 \uD56D\uBAA9\uC774 \uC788\uAC70\uB098 \uC694\uCCAD\uC774 \uCDA9\uB3CC\uD588\uC2B5\uB2C8\uB2E4. \uBB38\uC81C \uD56D\uBAA9\uC744 \uD655\uC778\uD558\uACE0 \uB2E4\uC2DC \uC2DC\uB3C4\uD558\uC138\uC694.";
  if (error.status === 400) return "\uC62C\uBC14\uB974\uC9C0 \uC54A\uC740 iCalendar \uD30C\uC77C\uC774\uAC70\uB098 \uC120\uD0DD \uC815\uBCF4\uAC00 \uC798\uBABB\uB418\uC5C8\uC2B5\uB2C8\uB2E4.";
  return scheduleFailure(error, action);
}
function scheduleItem(schedule) {
  return `<li class="schedule-item"><span class="schedule-date">${scheduleDate(schedule)}</span><div><strong>${escapeHtml(schedule.title)}</strong><p>${escapeHtml(schedule.location || "장소 없음")}</p></div><span class="schedule-time">${scheduleTime(schedule)}</span></li>`;
}
function localDateKey(value, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value));
  const part = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${part.year}-${part.month}-${part.day}`;
}
function zonedMidnight(dateKey, timeZone) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const wanted = Date.UTC(year, month - 1, day);
  let instant = wanted;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(instant));
    const fields = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
    const represented = Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second);
    instant += wanted - represented;
  }
  return new Date(instant);
}
function dateShift(dateKey, days) { const date = new Date(`${dateKey}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10); }
function calendarMarkup(state) {
  if (!state.calendarActive || !state.period) return "";
  const dates = [];
  for (let cursor = new Date(`${state.period.from}T12:00:00Z`), end = new Date(`${state.period.to}T12:00:00Z`); cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) dates.push(cursor.toISOString().slice(0, 10));
  const cells = dates.map((day) => {
    const items = state.periodItems.filter((item) => {
      if (item.all_day && item.start_date) return item.start_date <= day && day < (item.end_date || item.start_date);
      const starts = localDateKey(item.start_at, displayTimezone);
      const ends = item.end_at ? localDateKey(item.end_at, displayTimezone) : starts;
      return starts <= day && day <= ends;
    });
    return `<div class="calendar-day" role="gridcell"><strong>${escapeHtml(day.slice(5))}</strong>${items.slice(0, 4).map((item) => `<div class="calendar-event">${escapeHtml(item.title)}</div>`).join("")}${items.length > 4 ? `<small>외 ${items.length - 4}개</small>` : ""}</div>`;
  }).join("");
  return `<div class="calendar-grid ${state.calendarMode}" role="grid" aria-label="${state.calendarMode === "day" ? "일간" : state.calendarMode === "week" ? "주간" : "월간"} 일정 달력">${cells}</div>`;
}
function dashboardView(state) {
  const now = new Date();
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const nextDay = new Date(dayStart);
  nextDay.setDate(nextDay.getDate() + 1);
  const weekStart = new Date(dayStart);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() - Number(displayPrefs.weekStart) + 7) % 7));
  const nextWeek = new Date(weekStart);
  nextWeek.setDate(nextWeek.getDate() + 7);
  const active = state.items.filter((item) => item.status !== "cancelled");
  const upcoming = active.filter((item) => new Date(item.start_at) >= now);
  const count = (from, to) => active.filter((item) => { const start = new Date(item.start_at); return start >= from && start < to; }).length;
  const summary = state.loading || state.error ? "" : `<div class="card form-actions" aria-label="일정 조회 범위"><span>향후 90일 일정</span><span>현재 페이지 ${state.items.length}개</span><small>최대 20개씩 표시하며 페이지가 더 있으면 전체 보기를 사용하세요. 시간대 ${escapeHtml(displayTimezone)}</small></div>`;
  const body = state.loading
    ? loadingMarkup()
    : state.error
      ? errorMarkup(state.error)
      : upcoming.length
        ? `<ul class="schedule-list">${upcoming.slice(0, 5).map(scheduleItem).join("")}</ul>`
        : state.calendarActive ? `${calendarMarkup(state)}${emptyMarkup()}` : emptyMarkup();
  return `<div class="page-heading"><div><h1>내 일정</h1><p>다가오는 일정만 간단히 보여드립니다.</p></div><a class="btn btn-primary" href="#create">${icon("M12 5v14M5 12h14")}일정 만들기</a></div>${summary}<section class="card"><div class="card-head"><div><h2>다가오는 일정</h2><p>Core API에서 가져온 실제 일정입니다.</p></div><a href="#schedules">전체 보기</a></div>${body}</section>`;
}
const sourceLabels = { manual: "직접 입력", ai: "AI 추출", ics: "iCalendar" };

const scheduleStatuses = new Map([["confirmed", "확정"], ["tentative", "미정"], ["cancelled", "취소"]]);

function sourcePicker(source) {
  const options = Object.entries(sourceLabels).map(([value, label]) =>
    `<option value="${value}" ${value === source ? "selected" : ""}>${label}</option>`).join("");
  return `<label class="field"><span>일정 출처</span><select class="select" name="source"><option value="">전체</option>${options}</select></label>`;
}

function schedulesView(state) {
  const shown = state.period ? state.periodItems : state.items;
  const pageCount = Math.max(1, Math.ceil(shown.length / 20));
  const page = Math.min(state.page, pageCount - 1);
  const rows = shown
    .map(
      (item) =>
        `<tr><td><input type="checkbox" data-select-schedule="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.title)} 일정 선택" ${state.selectedScheduleIds.has(item.id) ? "checked" : ""}></td><td><strong>${escapeHtml(item.title)}</strong></td><td>${scheduleDate(item)} ${scheduleTime(item)}</td><td>${escapeHtml(item.location || "-")}</td><td><span class="badge">${scheduleStatuses.get(item.status) || "미확인"}</span></td><td><button class="btn btn-secondary" type="button" data-detail-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.title)} 일정 상세">상세</button> <button class="btn btn-secondary" type="button" data-edit-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.title)} 일정 수정">수정</button> <button class="btn btn-secondary" type="button" data-delete-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.title)} 일정 삭제">삭제</button>${item.recurrence || item.series_id ? `<label class="field"><span class="sr-only">\uBC18\uBCF5 \uC0AD\uC81C \uBC94\uC704</span><select class="select" data-series-delete-scope="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.title)} \uBC18\uBCF5 \uC0AD\uC81C \uBC94\uC704"><option value="this">\uC774 \uC77C\uC815\uB9CC</option><option value="following">\uC774 \uC77C\uC815\uACFC \uC774\uD6C4 \uC77C\uC815</option></select></label>` : ""}</td></tr>`,
    )
    .join("");
  const body = state.loading || state.periodLoading
    ? loadingMarkup()
    : state.periodError || state.error
      ? errorMarkup(state.periodError || state.error)
      : shown.length
      ? `<div class="form-actions"><button class="btn btn-secondary" type="button" data-delete-selected ${state.selectedScheduleIds.size ? "" : "disabled"}>선택한 일정 삭제 (${state.selectedScheduleIds.size})</button></div>${calendarMarkup(state)}<div class="table-wrap"><table class="schedule-table"><thead><tr><th><span class="sr-only">선택</span></th><th>제목</th><th>일시</th><th>장소</th><th>상태</th><th>작업</th></tr></thead><tbody>${rows}</tbody></table></div><div class="form-actions"><span>${shown.length}개 표시${state.period ? state.nextCursor ? " · 더 많은 결과가 있습니다." : " · 조회 결과의 끝입니다." : state.listNextCursor ? " · 더 많은 결과가 있습니다." : " · 조회 결과의 끝입니다."}</span>${(state.period ? state.nextCursor : state.listNextCursor) ? '<button class="btn btn-secondary" type="button" data-load-more>더 불러오기</button>' : ""}</div>`
        : state.calendarActive ? `${calendarMarkup(state)}${emptyMarkup()}` : emptyMarkup();
  return `<div class="page-heading"><div><h1>모든 일정</h1><p>${state.period ? "선택 기간" : state.showPast ? "과거 일정 포함" : "현재 이후 일정"} · 시작 시각순</p></div><a class="btn btn-primary" href="#create">${icon("M12 5v14M5 12h14")}일정 만들기</a></div><section class="card schedule-browser"><label class="field"><span>표시 시간대</span><select class="select" data-display-timezone>${displayZones.map((zone) => `<option value="${escapeHtml(zone)}" ${zone === displayTimezone ? "selected" : ""}>${escapeHtml(zone)}</option>`).join("")}</select></label><div class="form-actions calendar-navigation" aria-label="달력 탐색"><button class="btn btn-secondary" type="button" data-calendar-mode="day">일</button><button class="btn btn-secondary" type="button" data-calendar-mode="week">주</button><button class="btn btn-secondary" type="button" data-calendar-mode="month">월</button><button class="btn btn-secondary" type="button" data-calendar-nav="previous">이전</button><button class="btn btn-secondary" type="button" data-calendar-nav="today">오늘</button><button class="btn btn-secondary" type="button" data-calendar-nav="next">다음</button></div><form data-period-form class="form-actions"><label class="field"><span>시작 날짜 (표시 시간대)</span><input class="input" name="from" type="date" value="${escapeHtml(state.period?.from || "")}"></label><label class="field"><span>종료 날짜 (표시 시간대)</span><input class="input" name="to" type="date" value="${escapeHtml(state.period?.to || "")}"></label><label class="field"><span>제목·장소 검색</span><input class="input" name="q" value="${escapeHtml(state.period?.q || "")}" maxlength="255"></label><label class="field"><span>상태</span><select class="select" name="status"><option value="">모든 상태</option><option value="confirmed" ${state.period?.status === "confirmed" ? "selected" : ""}>확정</option><option value="tentative" ${state.period?.status === "tentative" ? "selected" : ""}>미정</option><option value="cancelled" ${state.period?.status === "cancelled" ? "selected" : ""}>취소</option></select></label>${sourcePicker(state.period?.source)}<button class="btn btn-secondary" type="submit">기간 조회</button><button class="btn btn-secondary" type="button" data-clear-period>기간 초기화</button></form><button class="btn btn-secondary" type="button" data-toggle-past>${state.showPast ? "다가오는 일정만" : "과거 일정도 보기"}</button> <button class="btn btn-secondary" type="button" data-refresh-list>새로고침</button>${body}</section>`;
}
function recurrenceControls(draft, editing = false) {
  const recurrence = draft.recurrence || {};
  const frequency = draft.recurrence_frequency ?? recurrence.frequency ?? "";
  const interval = draft.recurrence_interval ?? recurrence.interval ?? 1;
  const mode = draft.recurrence_end_mode ?? (recurrence.until ? "until" : "count");
  const weekdays = new Set(draft.weekdays ? (Array.isArray(draft.weekdays) ? draft.weekdays : [draft.weekdays]) : recurrence.weekdays || []);
  const exdates = draft.exdates ?? (recurrence.exdates || []).join(", ");
  const weekDaysMarkup = [["MO", "월"], ["TU", "화"], ["WE", "수"], ["TH", "목"], ["FR", "금"], ["SA", "토"], ["SU", "일"]].map(([value, label]) => `<label><input type="checkbox" name="weekdays" value="${value}" ${weekdays.has(value) ? "checked" : ""}>${label}</label>`).join(" ");
  const preview = draft.recurrence_preview;
  return `<fieldset class="form-card span-2"><legend>반복 일정</legend><div class="form-grid"><label class="field"><span>반복</span><select class="select" name="recurrence_frequency"><option value="">반복 안 함</option><option value="DAILY" ${frequency === "DAILY" ? "selected" : ""}>매일</option><option value="WEEKLY" ${frequency === "WEEKLY" ? "selected" : ""}>매주</option><option value="MONTHLY" ${frequency === "MONTHLY" ? "selected" : ""}>매월</option></select></label><label class="field"><span>간격 (1~30)</span><input class="input" name="recurrence_interval" type="number" min="1" max="30" value="${escapeHtml(interval)}"></label><label class="field"><span>종료 기준</span><select class="select" name="recurrence_end_mode"><option value="count" ${mode === "count" ? "selected" : ""}>횟수</option><option value="until" ${mode === "until" ? "selected" : ""}>종료 날짜</option></select></label><label class="field"><span>횟수 (1~100)</span><input class="input" name="recurrence_count" type="number" min="1" max="100" value="${escapeHtml(draft.recurrence_count ?? recurrence.count ?? 1)}"></label><label class="field"><span>종료 날짜 (시작 후 1년 이내)</span><input class="input" name="recurrence_until" type="date" value="${escapeHtml(draft.recurrence_until ?? recurrence.until ?? "")}"></label><div class="field"><span>요일 (매주 선택 사항)</span><div class="form-actions">${weekDaysMarkup}</div></div><label class="field span-2"><span>제외 날짜 (쉼표로 구분, 최대 100개)</span><input class="input" name="exdates" value="${escapeHtml(exdates)}" placeholder="2030-06-12, 2030-06-19"></label></div><div class="form-actions"><button class="btn btn-secondary" type="button" data-preview-recurrence>반복 미리보기</button></div>${draft.recurrence_preview_error ? `<p class="alert error" role="alert">${escapeHtml(draft.recurrence_preview_error)}</p>` : ""}${preview ? `<div aria-live="polite"><p>반복 미리보기 (${preview.occurrences?.length || 0}개)</p><ul>${(preview.occurrences || []).slice(0, 10).map((row) => `<li>${escapeHtml(row.start_date || row.start_at || "")} ${row.end_date ? `– ${escapeHtml(row.end_date)}` : ""}</li>`).join("")}</ul>${(preview.skipped || []).map((row) => `<p>${escapeHtml(row.local_date)}: 건너뜀 (${escapeHtml(row.reason)})</p>`).join("")}</div>` : ""}</fieldset>`;
}

function scheduleChangesFromForm(form, values) {
  const allDay = form.elements.namedItem("all_day").checked;
  const localTime = (value) => value ? (value.length === 16 ? `${value}:00` : value) : null;
  const startDate = values.start_at.slice(0, 10);
  const endDate = values.end_at ? values.end_at.slice(0, 10) : (() => { const next = new Date(`${startDate}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 1); return next.toISOString().slice(0, 10); })();
  if (allDay && endDate <= startDate) throw Object.assign(new Error("종일 일정의 종료일은 시작일보다 뒤여야 합니다."), { field: "end_at" });
  let recurrence = null;
  if (values.recurrence_frequency) {
    const interval = Number(values.recurrence_interval);
    if (!Number.isInteger(interval) || interval < 1 || interval > 30) throw Object.assign(new Error("반복 간격은 1~30 사이여야 합니다."), { field: "recurrence_interval" });
    const mode = values.recurrence_end_mode;
    if (mode === "count") {
      const count = Number(values.recurrence_count);
      if (!Number.isInteger(count) || count < 1 || count > 100) throw Object.assign(new Error("반복 횟수는 1~100 사이여야 합니다."), { field: "recurrence_count" });
      recurrence = { frequency: values.recurrence_frequency, interval, count };
    } else {
      const until = values.recurrence_until;
      const start = Date.parse(`${startDate}T00:00:00Z`);
      const end = Date.parse(`${until}T00:00:00Z`);
      const latest = new Date(`${startDate}T00:00:00Z`);
      latest.setUTCFullYear(latest.getUTCFullYear() + 1);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(until || "") || !Number.isFinite(end) || new Date(end).toISOString().slice(0, 10) !== until || until < startDate || until > latest.toISOString().slice(0, 10)) throw Object.assign(new Error("반복 종료일은 시작일부터 1년 이내여야 합니다."), { field: "recurrence_until" });
      recurrence = { frequency: values.recurrence_frequency, interval, until };
    }
    const weekdays = [...form.querySelectorAll('[name="weekdays"]:checked')].map((field) => field.value);
    if (weekdays.length) recurrence.weekdays = weekdays;
    const exdates = (values.exdates || "").split(",").map((date) => date.trim()).filter(Boolean);
    if (exdates.length > 100 || exdates.some((date) => !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)) throw Object.assign(new Error("제외 날짜는 올바른 YYYY-MM-DD 형식으로 100개까지 입력하세요."), { field: "exdates" });
    if (exdates.length) recurrence.exdates = [...new Set(exdates)];
  }
  return {
    title: values.title,
    timezone: values.timezone,
    ...(allDay ? { start_date: startDate, end_date: endDate, all_day: true } : { local_start_at: localTime(values.start_at), local_end_at: localTime(values.end_at), ...(values.start_fold ? { start_fold: values.start_fold } : {}), ...(values.end_fold ? { end_fold: values.end_fold } : {}), all_day: false }),
    location: values.location || null,
    description: values.description || null,
    status: values.status,
    recurrence,
    ...(values.recurrence_scope ? { scope: values.recurrence_scope } : {}),
  };
}

function createView(draft = {}, editing = false, reminderState = { ready: false, message: "" }) {
  const now =
    draft.start_at ||
    new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
  return `<div class="page-heading"><div><h1>${editing ? "일정 수정" : "일정 만들기"}</h1><p>현지 시각과 IANA 시간대로 저장합니다. DST가 겹치는 시각은 첫 번째 또는 두 번째 시각을 선택하세요.</p></div></div><form class="card form-card" data-schedule-form novalidate><div class="form-grid"><label class="field"><span>제목</span><input class="input" name="title" maxlength="255" required placeholder="팀 회의" value="${escapeHtml(draft.title || "")}"></label><label class="field"><span>시작 시간 (현지 시간)</span><input class="input" name="start_at" type="datetime-local" required value="${escapeHtml(now)}"></label><label class="field"><span>시간대 (IANA)</span><input class="input" name="timezone" maxlength="64" required value="${escapeHtml(draft.timezone || getBrowserTimezone())}"></label><label class="field"><span>시작 시간 중복 선택 (DST)</span><select class="select" name="start_fold"><option value="">자동</option><option value="earlier" ${draft.start_fold === "earlier" ? "selected" : ""}>첫 번째 시각</option><option value="later" ${draft.start_fold === "later" ? "selected" : ""}>두 번째 시각</option></select></label><label class="field"><span>종료 시간 (종일 일정은 종료일, 다음 날을 입력하면 그 날짜까지)</span><input class="input" name="end_at" type="datetime-local" value="${escapeHtml(draft.end_at || "")}"></label><label class="field"><span>종료 시간 중복 선택 (DST)</span><select class="select" name="end_fold"><option value="">자동</option><option value="earlier" ${draft.end_fold === "earlier" ? "selected" : ""}>첫 번째 시각</option><option value="later" ${draft.end_fold === "later" ? "selected" : ""}>두 번째 시각</option></select></label><label class="field"><span>장소</span><input class="input" name="location" maxlength="255" placeholder="온라인 또는 장소" value="${escapeHtml(draft.location || "")}"></label><label class="field"><span>상태</span><select class="select" name="status"><option value="confirmed" ${draft.status === "tentative" || draft.status === "cancelled" ? "" : "selected"}>확정</option><option value="tentative" ${draft.status === "tentative" ? "selected" : ""}>미정</option><option value="cancelled" ${draft.status === "cancelled" ? "selected" : ""}>취소</option></select></label><label class="field"><span>종일</span><input type="checkbox" name="all_day" ${draft.all_day ? "checked" : ""}></label>${editing ? (draft.recurrence || draft.series_id ? `<fieldset class="form-card span-2"><legend>&#51068;&#51221; &#48152;&#48373;</legend><p>&#49688;&#51221;&#54624; &#48276;&#50948;&#47484; &#49440;&#53469;&#54616;&#49464;&#50836;.</p><label class="field"><span>&#49688;&#51221; &#48276;&#50948;</span><select class="select" name="recurrence_scope"><option value="this" ${draft.recurrence_scope === "following" ? "" : "selected"}>&#51060; &#51068;&#51221;&#47564;</option><option value="following" ${draft.recurrence_scope === "following" ? "selected" : ""}>&#51060; &#51068;&#51221;&#44284; &#51060;&#54980; &#51068;&#51221;</option></select></label></fieldset>` : "") : recurrenceControls(draft)}${editing ? "" : `<label class="field"><span>\uB9AC\uB9C8\uC778\uB354 (\uBD84 \uC804, \uC120\uD0DD; Telegram \uC5F0\uACB0\u00B7\uC778\uC99D\u00B7\uB3D9\uC758 \uD544\uC694)</span><input class="input" name="reminder_minutes" type="number" min="0" max="10080" value="${escapeHtml(draft.reminder_minutes || "")}" placeholder="\uC5C6\uC74C" ${reminderState.ready ? "" : "disabled"}></label><p class="field-hint" data-reminder-status>${escapeHtml(reminderState.message)}</p>`}<label class="field span-2"><span>설명</span><textarea class="textarea" name="description" maxlength="10000" placeholder="선택 사항">${escapeHtml(draft.description || "")}</textarea></label></div><div class="form-actions"><a class="btn btn-secondary" href="#schedules">취소</a><span class="spacer"></span><button type="submit" class="btn btn-primary">일정 저장</button></div></form>`;
}

function candidateView(candidate, index) {
  const item = candidate.data;
  const start = item.start_at && !Number.isNaN(Date.parse(item.start_at)) ? localDateTime(item.start_at) : "";
  const end = item.end_at && !Number.isNaN(Date.parse(item.end_at)) ? localDateTime(item.end_at) : "";
  return `<fieldset class="card form-card" data-candidate="${index}" ${candidate.saved ? "disabled" : ""}>
    <legend>후보 ${index + 1}${candidate.saved ? " · 저장됨" : candidate.data.needs_confirmation ? " · 확인 필요" : ""}</legend>
    <label class="field"><input type="checkbox" name="selected" ${candidate.selected ? "checked" : ""}> 이 후보 저장</label>
    ${candidate.data.issues?.includes("possible_duplicate") ? `<p class="alert" role="status">같은 제목과 시간이 겹치는 기존 일정이 있을 수 있습니다. 저장하면 새 일정이 추가되며 기존 일정은 변경되지 않습니다.</p>` : ""}
    ${Array.isArray(candidate.data.issues) && candidate.data.issues.length ? `<p>확인 항목: ${escapeHtml(candidate.data.issues.join(", "))}</p>` : ""}
    ${candidate.data.needs_confirmation || candidate.data.issues?.includes("possible_duplicate") ? `<label class="field"><input type="checkbox" name="confirmed" ${candidate.confirmed ? "checked" : ""}> ${candidate.data.issues?.includes("possible_duplicate") ? "기존 일정과 겹칠 수 있음을 확인했습니다" : "불명확한 내용을 확인하고 직접 확정했습니다"}</label>` : ""}
    ${candidate.error ? `<p class="alert error" role="alert">${escapeHtml(candidate.error)}</p>` : ""}
    <div class="form-grid">
      <label class="field"><span>제목</span><input class="input" name="title" maxlength="255" required value="${escapeHtml(item.title || "")}"></label>
      <label class="field"><span>시작 (브라우저 시간대)</span><input class="input" type="datetime-local" name="start_at" required value="${escapeHtml(start)}"></label>
      <label class="field"><span>종료 (선택)</span><input class="input" type="datetime-local" name="end_at" value="${escapeHtml(end)}"></label>
      <label class="field"><span>종료 시간 중복 선택 (DST)</span><select class="select" name="end_fold"><option value="">자동</option><option value="earlier" ${item.end_fold === "earlier" ? "selected" : ""}>첫 번째 시각</option><option value="later" ${item.end_fold === "later" ? "selected" : ""}>두 번째 시각</option></select></label><label class="field"><span>장소</span><input class="input" name="location" maxlength="255" value="${escapeHtml(item.location || "")}"></label>
      <label class="field span-2"><span>설명</span><textarea class="textarea" name="description" maxlength="10000">${escapeHtml(item.description || "")}</textarea></label>
      <label class="field"><input type="checkbox" name="all_day" ${item.all_day ? "checked" : ""}> 종일</label>
    </div>
  </fieldset>`;
}

function extractView(state) {
  const draft = state.extract;
  return `<div class="page-heading"><div><h1>AI 일정 추출</h1><p>원문은 외부 AI로 전달됩니다. 개인정보와 비밀은 입력하지 마세요.</p></div><a class="btn btn-secondary" href="#create">직접 일정 만들기</a></div>
    <form class="card form-card" data-extract-form>
      ${draft.error ? `<div class="alert error" role="alert">${escapeHtml(draft.error)}</div>` : ""}
      <div class="form-grid">
        <label class="field span-2"><span>일정 원문</span><textarea class="textarea" name="text" required>${escapeHtml(draft.text)}</textarea></label>
        <label class="field"><span>기준 일시 (브라우저 시간대 ${escapeHtml(getBrowserTimezone())})</span><input class="input" name="now" type="datetime-local" required value="${escapeHtml(draft.now)}"></label>
        <label class="field"><span>해석 시간대 (IANA)</span><input class="input" name="timezone" required value="${escapeHtml(draft.timezone)}"></label>
        <label class="field span-2"><span>개인 Gemini 키 (선택, 이 화면의 메모리에만 유지)</span><input class="input" name="api_key" type="password" autocomplete="off"></label>
      </div><div class="form-actions"><button type="submit" class="btn btn-primary" ${draft.busy || (draft.keyUnavailable && !draft.key) ? "disabled" : ""}>${draft.busy ? "추출 중…" : "후보 추출"}</button></div>
    </form>
    ${draft.candidates.length ? `<form data-candidates-form novalidate><p>후보를 확인·수정하고 저장할 것만 선택하세요. 추출만으로는 저장되지 않습니다.${draft.truncated ? " 일부만 추출됐습니다. 원문을 나눠 다시 추출하세요." : ""}</p>${draft.candidates.map(candidateView).join("")}<div class="form-actions"><button type="submit" class="btn btn-primary" ${draft.saving || draft.candidates.every((item) => item.saved) ? "disabled" : ""}>${draft.saving ? "저장 중…" : "선택한 후보 저장"}</button></div></form>` : draft.extracted ? "<p>추출된 일정 후보가 없습니다. 원문을 바꿔 다시 시도하거나 직접 일정을 만드세요.</p>" : ""}`;
}

const deliveryStatuses = new Map([
  ["pending", "발송 대기"], ["processing", "처리 중"], ["sent", "발송 접수"],
  ["failed", "발송 실패"], ["skipped", "발송 생략"], ["cancelled", "발송 취소"], ["unknown", "결과 미확인"],
]);

function deliverySummary(row) {
  const channel = row.channel === "telegram" ? "Telegram" : row.channel;
  return escapeHtml(`${channel} · ${deliveryStatuses.get(row.status) || "상태 미확인"}`);
}

function scheduleNotifications(id, notifications, isCurrent, upcoming) {
  const section = document.createElement("section");
  section.dataset[upcoming ? "scheduleUpcoming" : "scheduleHistory"] = "";
  const label = upcoming ? "예정 알림" : "알림 기록";
  section.innerHTML = `<h3>이 일정의 ${label} · ${upcoming ? "향후" : "최근"} 30일</h3>
    <button type="button" class="btn btn-secondary">${label} 조회</button>
    <div role="status"></div>`;
  const button = section.querySelector("button");
  const result = section.querySelector("[role=status]");
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
    button.disabled = true;
    result.textContent = `이 일정의 ${label}을 조회할 수 없습니다.`;
    return section;
  }
  button.addEventListener("click", async () => {
    if (!isCurrent() || button.hasAttribute("aria-disabled")) return;
    button.setAttribute("aria-disabled", "true");
    result.textContent = `${label}을 불러오는 중…`;
    try {
      const payload = upcoming ? await notifications.upcoming(id) : await notifications.recent(id);
      if (!isCurrent() || !section.isConnected) return;
      const rows = payload?.notifications;
      if (payload?.schedule_id !== id || !Array.isArray(rows) || rows.some((row) => row?.schedule_id !== id || row.is_test)) {
        result.textContent = `이 일정에 해당하는 ${label}인지 확인할 수 없습니다.`;
        button.textContent = "다시 시도";
        return;
      }
      if (payload.view) {
        const display = (page) => {
          result.innerHTML = notificationPageView(page, false);
          bindPreviewPages(result, page, notifications, id, isCurrent, display);
        };
        display({ ...payload, positions: [] });
      }
      else result.innerHTML = rows.length ? `<ul class="schedule-list notification-list">${rows.map((row) => {
        const date = new Date(row.scheduled_at || row.created_at);
        const time = Number.isFinite(date.getTime()) ? date.toLocaleString("ko-KR", { timeZone: displayTimezone }) : "시각 미상";
        return `<li class="schedule-item"><div><strong>${deliverySummary(row)}</strong><p>${escapeHtml(time)} · 시도 ${Number(row.attempt_count) || 0}회</p></div></li>`;
      }).join("")}</ul>` : "최근 30일간 알림 기록이 없습니다.";
      button.textContent = `${label} 새로고침`;
    } catch (error) {
      if (!isCurrent() || !section.isConnected) return;
      result.textContent = upcoming ? "이 일정의 예정 알림을 확인할 수 없습니다. 잠시 후 다시 시도하세요."
        : error.cause === "invalid_history" ? "이 일정에 해당하는 알림 기록인지 확인할 수 없습니다."
        : "지금은 알림 기록을 불러올 수 없습니다. 잠시 후 다시 시도하세요.";
      button.textContent = "다시 시도";
    } finally {
      button.removeAttribute("aria-disabled");
    }
  });
  return section;
}

function previewDescription(item) {
  const channel = { telegram: "Telegram", push: "푸시", email: "이메일" }[item.channel];
  const hint = {
    eligible: "현재 설정에서 발송 가능",
    channel_unavailable: "채널 비활성",
    no_consent: "수신 동의 필요",
    not_connected: "채널 연결 필요",
    quiet_hours: "방해 금지로 건너뛸 예정",
  }[item.delivery_hint];
  const quiet = item.quiet_hours_match ? "방해 금지 시간" : "방해 금지 시간 외";
  const description = !hint ? quiet : item.delivery_hint === "quiet_hours" ? hint : `${hint} · ${quiet}`;
  return `${channel} · <span class="${item.quiet_hours_match ? "quiet-match" : ""}">${description}</span>`;
}

// Keep only page boundaries in memory. Each page is fetched again so cancelled
// reminders are not restored from a stale browser cache when navigating back.
function bindPreviewPages(container, page, client, scheduleId, isCurrent, display) {
  const navigation = container?.querySelector("[data-preview-pages]");
  if (!navigation) return;
  const buttons = navigation.querySelectorAll("button");
  const status = navigation.querySelector("[role=status]");
  const active = () => isCurrent() && navigation.isConnected;
  for (const button of buttons) button.addEventListener("click", async () => {
    if (!active() || navigation.hasAttribute("aria-busy")) return;
    const positions = [...page.positions];
    if (button.dataset.pageAction === "next") {
      const last = page.notifications.at(-1);
      positions.push({ cursor: page.next_cursor, from: page.from, to: page.to, timezone: page.timezone,
        scheduled_at: last.scheduled_at ?? last.created_at, dispatch_id: last.dispatch_id });
    } else if (button.dataset.pageAction === "back") positions.pop();
    else positions.length = 0;
    navigation.setAttribute("aria-busy", "true");
    for (const element of buttons) element.disabled = true;
    const recent = page.view === "recent";
    status.textContent = recent ? "알림 기록을 불러오는 중…" : "예정 알림을 불러오는 중…";
    try {
      const next = recent ? await client.recent(scheduleId, positions.at(-1))
        : await client.upcoming(scheduleId, positions.at(-1));
      if (!active()) return;
      if (next.next_cursor && positions.some((item) => item.cursor === next.next_cursor)) throw new Error("invalid_cursor");
      display({ ...next, positions });
      container.querySelector(".upcoming-overview, .recent-overview")?.focus();
    } catch (error) {
      if (!active()) return;
      status.textContent = error.code === "invalid_cursor"
        ? "조회 시간이 만료됐습니다. 처음부터 다시 조회하세요."
        : "다음 목록을 확인하지 못했습니다. 현재 목록은 유지됩니다.";
      navigation.querySelector("[data-page-action=first]").hidden = false;
    } finally {
      navigation.removeAttribute("aria-busy");
      for (const element of buttons) element.disabled = false;
    }
  });
}

function pageNavigation({ positions, next_cursor, notifications, view }) {
  const page = positions.length + 1;
  if (page === 1 && !next_cursor) return "";
  const empty = view === "recent" ? "더 이상 알림 기록이 없습니다." : "더 이상 예정된 알림이 없습니다.";
  return `<div data-preview-pages>
    <button type="button" class="btn btn-secondary" data-page-action="first" ${page < 3 ? "hidden" : ""}>처음부터</button>
    ${page > 1 ? '<button type="button" class="btn btn-secondary" data-page-action="back">이전</button>' : ""}
    ${next_cursor ? '<button type="button" class="btn btn-secondary" data-page-action="next">다음</button>' : ""}
    <span role="status">${notifications.length ? "페이지당 최대 100건" : empty}</span>
  </div>`;
}

const notificationReasons = new Map([
  ["do_not_disturb", "방해 금지 시간"], ["grace_expired", "발송 시간 경과"],
  ["channel_not_connected", "연결된 채널 없음"], ["consent_revoked", "수신 동의 해제"],
  ["stale_dispatch", "알림 변경"], ["stale_schedule", "일정 변경"],
  ["provider_unavailable", "채널 사용 불가"], ["retry_exhausted", "재시도 횟수 초과"],
]);

function notificationPageView(preview, showDetails) {
  const { notifications, timezone, has_more, next_cursor, positions } = preview;
  const page = positions.length + 1;
  const paged = page > 1 || next_cursor;
  const recent = preview.view === "recent";
  if (!notifications.length && page === 1) {
    if (recent) return showDetails ? "<p>최근 알림 이력이 없습니다.</p>" : "<p>최근 30일간 알림 기록이 없습니다.</p>";
    return "<p>앞으로 30일 동안 예정된 알림이 없습니다.</p>";
  }
  const blocked = notifications.filter((item) => item.quiet_hours_match).length;
  const formatter = new Intl.DateTimeFormat("ko-KR", {
    timeZone: timezone, month: "long", day: "numeric", weekday: "short",
    hour: "2-digit", minute: "2-digit", hour12: displayPrefs.hourCycle === "12",
  });
  if (recent) {
    return `<div class="recent-overview" tabindex="-1">
      <strong>${paged ? page + "페이지 · " : ""}알림 기록 ${notifications.length}건</strong>
      <p class="muted">${escapeHtml(timezone)} 기준 · 최근 30일 · 최신순</p>
      ${pageNavigation(preview)}
    </div><ul class="schedule-list notification-list recent-list">${notifications.map((item) => {
      const at = item.scheduled_at ?? item.created_at;
      const reason = notificationReasons.get(item.reason_code);
      const channel = item.channel === "push" ? "푸시" : item.channel === "email" ? "이메일" : "Telegram";
      return `<li class="schedule-item">
        <div><strong>${item.is_test ? '<span class="test-label">테스트</span> ' : ""}${deliverySummary({ ...item, channel })}</strong>
          <p><time datetime="${at}">${escapeHtml(formatter.format(new Date(at)))}</time> · 시도 ${item.attempt_count}회${reason ? " · " + reason : ""}</p></div>
        ${showDetails && item.schedule_id ? `<button class="btn btn-secondary" data-detail-id="${item.schedule_id}" type="button">상세</button>` : ""}
      </li>`;
    }).join("")}</ul>`;
  }
  return `<div class="upcoming-overview" tabindex="-1">
    <strong>${paged ? page + "페이지 · " : ""}예정 알림 ${notifications.length}건 · 방해 금지 ${blocked}건</strong>
    <p class="muted">${escapeHtml(timezone)} 기준입니다. 실제 발송은 알림 시점의 채널과 수신 설정에 따라 달라집니다.</p>
    ${pageNavigation(preview) || (has_more ? "<p>가까운 순으로 100건을 표시합니다. 해당 일정 상세에서 더 확인할 수 있습니다.</p>" : "")}
    </div><ul class="schedule-list notification-list upcoming-list">${notifications.map((item) =>
      `<li class="schedule-item">
        <div><strong><time datetime="${item.scheduled_at}">${escapeHtml(formatter.format(new Date(item.scheduled_at)))}</time></strong>
        <p>${previewDescription(item)}</p></div>
        ${showDetails ? `<button class="btn btn-secondary" data-detail-id="${item.schedule_id}" type="button">상세</button>` : ""}
      </li>`).join("")}</ul>`;
}

function historyView(state) {
  if (state.notificationHistoryLoading) return loadingMarkup();
  if (state.notificationHistoryError) return `<p class="alert error" role="alert">${escapeHtml(state.notificationHistoryError)}</p>`;
  if (state.notificationPage) return notificationPageView(state.notificationPage, true);
  return `<ul class="schedule-list notification-list">${state.notificationHistory.map((item) =>
    `<li class="schedule-item"><div><strong>${deliverySummary(item)}</strong><p>${escapeHtml(new Date(item.scheduled_at || item.created_at).toLocaleString("ko-KR"))}</p></div><span>시도 ${Number(item.attempt_count) || 0}회</span></li>`
  ).join("") || "<li>최근 알림 이력이 없습니다.</li>"}</ul>`;
}

function quietImpactMarkup(result) {
  const { total, timezone, added, removed } = result;
  const date = new Intl.DateTimeFormat("ko-KR", {
    timeZone: timezone, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const comparison = (label, hours, matches) => `
    <div><span>${label}</span><strong>${matches.toLocaleString("ko-KR")}건</strong>
      <progress max="${total || 1}" value="${matches}" aria-hidden="true"></progress>
      <span>${hours ? hours.start + " – " + hours.end : "방해 금지 해제"}</span></div>`;
  return `<section class="quiet-comparison" aria-label="저장 전 방해 금지 비교">
    <h4>향후 30일 · Telegram 예약 ${total.toLocaleString("ko-KR")}건</h4>
    <p>${date.format(Date.parse(result.from))} – ${date.format(Date.parse(result.to))} · ${escapeHtml(timezone)}</p>
    <div class="quiet-counts">
      ${comparison("현재 방해 금지", result.current, result.current_matches)}
      ${comparison("변경 후 방해 금지", result.proposed, result.proposed_matches)}
    </div>
    <p>${total === 0 ? "비교할 Telegram 예약이 없습니다." :
      `새로 포함 <b>${added.toLocaleString("ko-KR")}건</b> · 제외 <b>${removed.toLocaleString("ko-KR")}건</b>`}</p>
    <p>예약 시각이 방해 금지 시간에 드는지만 비교합니다. 채널 연결 상태나 실제 수신 여부는 반영하지 않습니다.</p>
  </section>`;
}

function createQuietEditor({ notifications, isCurrent, saved, notify }) {
  const form = document.createElement("form");
  form.dataset.notificationPrefs = "";
  form.innerHTML = `
    <h3>방해 금지 시간</h3>
    <p data-quiet-zone></p>
    <div class="form-grid">
      <label class="field">시작<input class="input" type="time" name="quiet_start"></label>
      <label class="field">종료<input class="input" type="time" name="quiet_end"></label>
    </div>
    <p>두 시간을 모두 비우고 저장하면 방해 금지가 해제됩니다.</p>
    <div class="quiet-actions">
      <button class="btn btn-secondary" type="button" data-quiet-preview>저장 전 영향 비교</button>
      <button class="btn btn-secondary" type="button" data-quiet-clear>시간 비우기</button>
    </div>
    <div role="status" aria-live="polite" data-quiet-impact></div>
    <button class="btn btn-primary" type="submit">방해 금지 저장</button>`;
  const start = form.elements.quiet_start;
  const end = form.elements.quiet_end;
  const compare = form.querySelector("[data-quiet-preview]");
  const clear = form.querySelector("[data-quiet-clear]");
  const save = form.querySelector("[type=submit]");
  const result = form.querySelector("[data-quiet-impact]");
  let dirty = false;
  let baseline;
  let pending;
  let saving = false;
  const invalidate = () => {
    pending?.abort();
    pending = null;
    result.replaceChildren();
    compare.disabled = saving;
    compare.textContent = "저장 전 영향 비교";
  };
  const change = () => {
    dirty = true;
    invalidate();
  };
  form.addEventListener("input", change);
  form.addEventListener("change", change);
  clear.addEventListener("click", () => {
    start.value = end.value = "";
    change();
    compare.focus();
  });
  const read = () => {
    if (!form.reportValidity()) return;
    if (start.value && end.value && start.value !== end.value) {
      return { quiet_hours: { start: start.value, end: end.value } };
    }
    if (!start.value && !end.value) return { quiet_hours: null };
    result.textContent = start.value === end.value ? "시작과 종료를 다른 시각으로 설정하세요." : "시작과 종료를 모두 입력하거나 모두 비워 주세요.";
    (start.value ? end : start).focus();
  };
  compare.addEventListener("click", async () => {
    if (pending || saving || !isCurrent()) return;
    const fields = read();
    if (!fields) return;
    const request = new AbortController();
    pending = request;
    compare.disabled = true;
    const current = () => isCurrent() && pending === request;
    result.textContent = "향후 30일의 예약 시각을 비교하고 있습니다.";
    try {
      const preview = await notifications.previewPreferences(fields, request.signal);
      if (!current()) return;
      result.innerHTML = quietImpactMarkup(preview);
    } catch (error) {
      if (!current()) return;
      result.textContent = error.code === "quiet_preview_limit" ? "예약 시각이 조회 한도를 넘어 비교할 수 없습니다."
        : error.code === "quiet_preview_incomplete" ? "일부 예약 시각을 확인할 수 없습니다. 잠시 후 다시 시도하세요."
        : error.cause === "invalid_impact" ? error.message : "방해 금지 설정을 비교하지 못했습니다. 다시 시도하세요.";
      compare.textContent = "다시 비교";
    } finally {
      if (current()) {
        pending = null;
        compare.disabled = false;
      }
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || !isCurrent()) return;
    invalidate();
    const fields = read();
    if (!fields) return;
    saving = true;
    for (const control of form.elements) control.disabled = true;
    save.textContent = "저장 중…";
    try {
      const preferences = await notifications.setPreferences(fields);
      if (!isCurrent()) return;
      dirty = false;
      notify("방해 금지 시간을 저장했습니다.");
      saved(preferences);
    } catch {
      if (isCurrent()) notify("방해 금지 시간을 저장하지 못했습니다. 다시 시도하세요.", true);
    } finally {
      saving = false;
      for (const control of form.elements) control.disabled = false;
      save.textContent = "방해 금지 저장";
    }
  });
  const sync = (prefs, timezone) => {
    const next = JSON.stringify([prefs?.quiet_hours?.start, prefs?.quiet_hours?.end, timezone]);
    if (baseline !== next) invalidate();
    baseline = next;
    if (!dirty && !saving && !start.validity.badInput && !end.validity.badInput) {
      start.value = prefs?.quiet_hours?.start || "";
      end.value = prefs?.quiet_hours?.end || "";
    }
    form.querySelector("[data-quiet-zone]").textContent = timezone ? "계정 시간대 · " + timezone : "계정 시간대를 확인하고 있습니다.";
  };
  return { form, sync, invalidate };
}

function notificationSettingsView(state) {
  const channels = state.channelsLoading ? loadingMarkup() : state.channelsError ? `<p class="alert error" role="alert">${escapeHtml(state.channelsError)}</p>` : `<ul class="schedule-list">${state.channels.map((channel) => `<li class="schedule-item"><div><strong>Telegram ${channel.verified ? "연결됨" : "인증 대기"}</strong><p>${escapeHtml(channel.masked_destination || "목적지 비공개")} · 동의 ${channel.consent ? "사용" : "중지"}</p></div>${channel.verified ? `<button class="btn btn-secondary" data-consent-id="${escapeHtml(channel.id)}" data-consent="${!channel.consent}">${channel.consent ? "알림 중지" : "알림 동의"}</button> <button class="btn btn-secondary" data-test-channel="${escapeHtml(channel.id)}">테스트 알림</button> <button class="btn btn-secondary" data-remove-channel="${escapeHtml(channel.id)}">연결 해제</button>` : ""}</li>`).join("") || "<li>연결된 알림 채널이 없습니다.</li>"}</ul>`;
  const upcoming = state.notificationHistoryWindow === "upcoming";
  return `<section class="card form-card"><h2>알림 설정</h2><p>알림을 보내려면 채널 연결과 별도 동의가 필요합니다. 연결만으로 예약 알림이 전송되지는 않습니다.</p>${state.notifyCapabilities?.channels?.telegram?.available ? "" : "<p class=\"alert info\">Telegram 알림 채널이 현재 비활성화되어 있습니다.</p>"}<button class="btn btn-secondary" type="button" data-connect-telegram ${state.notifyCapabilities?.channels?.telegram?.available ? "" : "disabled"}>Telegram 연결</button>${state.telegramVerificationUrl ? `<p>Telegram에서 ${new Date(state.telegramVerificationExpiresAt).toLocaleTimeString("ko-KR")}까지 연결을 완료하세요. <a href="${escapeHtml(state.telegramVerificationUrl)}" target="_blank" rel="noopener noreferrer">Telegram 인증 열기</a></p>` : ""}<button class="btn btn-secondary" type="button" data-refresh-notifications>새로고침</button>${channels}<div data-quiet-slot></div>
    <h3>알림 기록과 예정</h3>
    <div class="form-actions history-tabs" aria-label="알림 조회 기간">
      <button class="btn btn-secondary" type="button" data-history-window="recent" aria-pressed="${!upcoming}">최근 30일</button>
      <button class="btn btn-secondary" type="button" data-history-window="upcoming" aria-pressed="${upcoming}">예정 알림 30일</button>
    </div>
    <div data-history-results aria-live="polite">${historyView(state)}</div></section>`;
}

function refreshExpiry(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) return "";
  const expiry = new Date(value);
  if (!Number.isFinite(expiry.getTime()) || expiry.toISOString().slice(0, 19) !== value.slice(0, 19)) return "";
  return `<br>현재 갱신 토큰 만료 <time datetime="${value}">${escapeHtml(expiry.toLocaleString("ko-KR"))}</time>`;
}

function settingsView(state) {
  const account = state.account || {};
  const sessions = state.sessionsLoading ? loadingMarkup() : state.sessionsError
    ? `<p class="alert error" role="alert">${escapeHtml(state.sessionsError)}</p>`
    : `<ul class="schedule-list session-list">${state.sessions.map((session) =>
      `<li class="schedule-item"><div>
        <strong><bdi data-session-name>${escapeHtml(session.label || "로그인 세션")}</bdi>${session.is_current ? " · 현재 세션" : ""}</strong>
        <p>시작 ${escapeHtml(new Date(session.created_at).toLocaleString("ko-KR"))}<br>최근 활동 ${escapeHtml(new Date(session.last_active_at).toLocaleString("ko-KR"))}${refreshExpiry(session.refresh_expires_at)}</p></div>
        <div class="session-actions">
          <button class="btn btn-secondary" type="button" data-session-label="${escapeHtml(session.family_id)}">${session.label ? "별명 수정" : "별명 추가"}</button>
          ${session.is_current ? "<span>현재 로그인</span>" : `<button class="btn btn-secondary" type="button" data-revoke-session="${escapeHtml(session.family_id)}">세션 종료</button>`}
        </div></li>`).join("") || "<li>활성 세션이 없습니다.</li>"}</ul>`;
  return `<div class="page-heading"><div><h1>설정</h1><p>표시 설정은 이 브라우저에 저장되며 일정의 실제 시각은 바뀌지 않습니다.</p></div></div><section class="card form-card"><h2>계정 정보</h2><form data-account-form><div class="form-grid"><label class="field"><span>이메일</span><input class="input" value="${escapeHtml(account.email || "")}" disabled></label><label class="field"><span>이름</span><input class="input" name="display_name" maxlength="100" required value="${escapeHtml(account.display_name || "")}"></label><label class="field"><span>시간대</span><input class="input" name="timezone" maxlength="64" required value="${escapeHtml(account.timezone || getBrowserTimezone())}"></label></div><div class="form-actions"><button class="btn btn-primary" type="submit">계정 정보 저장</button></div></form><div class="form-actions"><button class="btn btn-secondary" type="button" data-request-verification>현재 이메일 인증 메일 다시 보내기</button></div><form data-email-change-form><h3>이메일 변경</h3><div class="form-grid"><label class="field"><span>새 이메일</span><input class="input" type="email" name="new_email" autocomplete="email" required></label><label class="field"><span>현재 비밀번호</span><input class="input" type="password" name="current_password" autocomplete="current-password" required></label></div><div class="form-actions"><button class="btn btn-secondary" type="submit">인증 메일 요청</button></div></form><form data-password-form><h3>비밀번호 변경</h3><div class="form-grid"><label class="field"><span>현재 비밀번호</span><input class="input" type="password" name="current_password" autocomplete="current-password" required></label><label class="field"><span>새 비밀번호</span><input class="input" type="password" name="new_password" autocomplete="new-password" minlength="12" maxlength="128" required></label></div><div class="form-actions"><button class="btn btn-secondary" type="submit">비밀번호 변경</button></div></form><form data-delete-account-form><h3>계정 삭제</h3><p>삭제 요청 후 계정 접근이 차단됩니다. 완료 여부는 삭제 영수증으로 확인할 수 있습니다.</p><label class="field"><span>현재 비밀번호</span><input class="input" type="password" name="current_password" autocomplete="current-password" required></label><label class="field"><span><input type="checkbox" name="confirm" required> 계정 삭제를 요청합니다.</span></label><div class="form-actions"><button class="btn btn-secondary" type="submit">계정 삭제 요청</button></div></form></section>${notificationSettingsView(state)}<section class="card form-card"><h2>일정 표시</h2><div class="form-grid"><label class="field"><span>날짜 표시</span><select class="select" data-pref="dateStyle"><option value="short" ${displayPrefs.dateStyle === "short" ? "selected" : ""}>월·일</option><option value="year" ${displayPrefs.dateStyle === "year" ? "selected" : ""}>년·월·일</option></select></label><label class="field"><span>시간 표시</span><select class="select" data-pref="hourCycle"><option value="24" ${displayPrefs.hourCycle === "24" ? "selected" : ""}>24시간제</option><option value="12" ${displayPrefs.hourCycle === "12" ? "selected" : ""}>12시간제</option></select></label><label class="field"><span>주 시작 요일</span><select class="select" data-pref="weekStart"><option value="1" ${displayPrefs.weekStart === "1" ? "selected" : ""}>월요일</option><option value="0" ${displayPrefs.weekStart === "0" ? "selected" : ""}>일요일</option></select></label></div></section><section class="card form-card"><h2>로그인 세션</h2><p>개별 세션을 종료하거나 현재 세션 외의 모든 세션의 토큰 갱신을 차단할 수 있습니다. 이미 발급된 접근 토큰은 최대 1시간 더 유효할 수 있습니다.</p><button class="btn btn-secondary" type="button" data-revoke-others>현재 세션 외 모두 종료</button> <button class="btn btn-secondary" type="button" data-refresh-sessions>세션 새로고침</button>${sessions}</section>`;
}

function init() {
  const mailLink = /^\/account\/action\/?$/.test(location.pathname);
  const actionParams = new URLSearchParams(location.hash.slice(1));
  const legacyAction = actionParams.has("reset") ? "reset" : actionParams.has("verify") ? "verify" : "";
  if (mailLink || legacyAction) history.replaceState(null, "", "/");
  const config = readConfig();
  const auth = new AuthClient({ config, onSessionExpired: () => {
    if (application.hidden) return;
    clearPrivateState();
    closeMenu();
    application.hidden = true;
    anonymous.hidden = false;
    setMode("login");
    feedback("로그인 정보가 만료되었습니다. 다시 로그인하세요.", "error");
  } });
  const schedules = new ScheduleClient({ config, authClient: auth });
  const notifications = new NotifyClient({ authClient: auth, basePath: config.notifyBasePath ?? "/api/notify" });
  const anonymous = document.querySelector("[data-auth-anonymous]");
  const application = document.querySelector("[data-authenticated]");
  const serviceStatus = document.querySelector("[data-service-status]");
  const view = document.querySelector("[data-view]");
  const toast = document.querySelector("[data-toast]");
  // Rebuild the complete private state on each identity change. No file
  // preview, selection, cursor or mutation key belongs to a later login.
  const newPrivateState = () => ({
    items: [], loading: false, error: "", showPast: false, page: 0, listRange: null, listNextCursor: null,
    calendarMode: "week", calendarDate: new Date(), calendarActive: false,
    period: null, periodItems: [], periodLoading: false, periodError: "", nextCursor: null,
    icsError: "",
    importer: importPanel({
      schedules, auth, failure: icsImportFailure,
      active: (panel) => state.importer === panel && !application.hidden,
      refresh: () => {
        weekPanel?.reload();
        return loadSchedules(false, { background: true });
      },
    }),
    selectedScheduleIds: new Set(), bulkDeleteOperation: null, cloneKeys: new Map(),
    draft: {}, editDraft: {}, editingId: null, editKey: null, editKeyAt: 0, editFingerprint: null,
    deleteKeys: new Map(), createKey: null, createKeyAt: 0, createFingerprint: null,
    formDirty: false, formBaseline: "", formRoute: "", lastHash: location.hash,
    sessions: [], sessionsLoading: false, sessionsError: "", account: null,
    channels: [], channelsLoading: false, channelsError: "", notifyCapabilities: null,
    reminderAvailabilityLoading: false, reminderAvailabilityAt: 0, reminderAvailabilityError: "",
    telegramVerificationUrl: "", telegramVerificationExpiresAt: "", testNotificationKeys: new Map(),
    notificationPrefs: null, notificationHistory: [], notificationHistoryWindow: "recent",
    notificationPage: null, notificationHistoryLoading: false, notificationHistoryError: "",
    extract: {
      text: "", now: localDateTime(new Date()), timezone: getBrowserTimezone(), key: "", keyUnavailable: false,
      candidates: [], error: "", busy: false, saving: false, extracted: false, truncated: false, generation: 0,
    },
  });
  const state = newPrivateState();
  const titles = {
    extract: ["AI", "일정 추출"],
    settings: ["ACCOUNT", "설정"],
    dashboard: ["WORKSPACE", "개요"],
    schedules: ["SCHEDULES", "모든 일정"],
    create: ["SCHEDULES", "일정 만들기"],
    edit: ["SCHEDULES", "일정 수정"],
  };
  let toastTimer;
  let suppressHashChange = false;
  const currentRoute = () =>
    titles[location.hash.slice(1)] ? location.hash.slice(1) : "dashboard";
  const setBusy = (form, busy, label) => {
    const button = form.querySelector("button[type=submit]");
    if (!button) return;
    if (!button.dataset.label) button.dataset.label = button.textContent;
    button.disabled = busy;
    button.textContent = busy ? label : button.dataset.label;
  };
  const resetFormFields = (form) => {
    for (const field of Array.from(form.elements)) {
      if (field instanceof HTMLInputElement && ["checkbox", "radio"].includes(field.type)) field.checked = field.defaultChecked;
      else if (field instanceof HTMLSelectElement) {
        field.selectedIndex = -1;
        for (let index = 0; index < field.options.length; index++) {
          if (field.options[index].defaultSelected) field.selectedIndex = index;
        }
      }
      else if ("value" in field) field.value = field.defaultValue;
    }
  };
  const feedback = (message, type = "info") => {
    const target = document.querySelector("[data-auth-message]");
    target.textContent = message;
    target.className = `alert ${type}`;
  };
  const registerForm = document.querySelector("[data-register-form]");
  const registerError = (name, message) => {
    const input = registerForm.elements.namedItem(name);
    const error = registerForm.querySelector(`[data-error-for="${name}"]`);
    input.setAttribute("aria-invalid", String(Boolean(message)));
    error.textContent = message;
  };
  const fieldError = (scope, name, message) => {
    const input = scope.querySelector(`[name="${name}"]`);
    if (!input) return;
    let error = input.parentElement.querySelector(`[data-field-error="${name}"]`);
    if (!error) {
      error = document.createElement("small");
      error.className = "field-error";
      error.dataset.fieldError = name;
      error.id = `field-error-${scope.dataset.candidate ?? "schedule"}-${name}`;
      error.setAttribute("aria-live", "polite");
      input.insertAdjacentElement("afterend", error);
      input.setAttribute("aria-describedby", error.id);
      input.addEventListener("input", () => fieldError(scope, name, ""));
    }
    error.textContent = message;
    input.setAttribute("aria-invalid", String(Boolean(message)));
  };
  const validateRegistration = () => {
    const fields = Object.fromEntries(new FormData(registerForm));
    fields.email = fields.email.trim().toLowerCase();
    fields.display_name = fields.display_name.trim();
    fields.timezone = fields.timezone.trim();
    registerForm.elements.namedItem("email").value = fields.email;
    const errors = {
      display_name: !fields.display_name ? "이름을 입력하세요." : Array.from(fields.display_name).length > 100 ? "이름은 100자 이하여야 합니다." : "",
      email: !fields.email ? "이메일을 입력하세요." : Array.from(fields.email).length > 320 ? "이메일은 320자 이하여야 합니다." : !/^[^\s@.]+(?:\.[^\s@.]+)*@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(fields.email) ? "올바른 이메일 형식을 입력하세요." : "",
      password: Array.from(fields.password).length < 12 || Array.from(fields.password).length > 128 ? "비밀번호는 12~128자여야 합니다." : "",
      password_confirmation: fields.password_confirmation !== fields.password ? "비밀번호가 일치하지 않습니다." : "",
      timezone: !fields.timezone ? "시간대를 입력하세요." : Array.from(fields.timezone).length > 64 ? "시간대는 64자 이하여야 합니다." : "",
    };
    if (!errors.timezone) {
      try { new Intl.DateTimeFormat("en", { timeZone: fields.timezone }); }
      catch { errors.timezone = "올바른 시간대를 입력하세요."; }
    }
    Object.entries(errors).forEach(([name, message]) => registerError(name, message));
    const firstInvalid = Object.entries(errors).find(([, message]) => message);
    if (firstInvalid) registerForm.elements.namedItem(firstInvalid[0]).focus();
    delete fields.password_confirmation;
    return firstInvalid ? null : fields;
  };
  const notify = (message, error = false) => {
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.className = `toast${error ? " error" : ""}`;
    toast.hidden = false;
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 4200);
  };
  const refreshServiceStatus = async () => {
    let message = "일정 API 상태를 확인할 수 없습니다. 연결을 확인하고 다시 시도하세요.";
    try {
      const response = await fetch(`${config.scheduleBasePath.replace(/\/+$/, "")}/status`, { signal: AbortSignal.timeout(5000) });
      const status = await response.json();
      if (status.schedules === "available" && status.followup === "available" && response.ok) message = "";
      else if (status.schedules === "available" && status.followup === "delayed" && response.ok) message = "일정 기능은 사용 가능하지만 후속 처리 전달이 지연 중입니다. 알림 등 후속 결과를 기다려 주세요.";
      else if (status.schedules === "unavailable") message = "일정 기능을 현재 사용할 수 없습니다. 잠시 후 다시 시도하세요.";
    } catch { /* A failed status check must not appear healthy. */ }
    serviceStatus.textContent = message;
    serviceStatus.hidden = !message;
  };
  const menuButton = document.querySelector("button[data-menu-toggle]");
  const sidebar = document.querySelector(".d-sidebar");
  const closeMenu = () => {
    const restoreFocus =
      application.classList.contains("menu-open") &&
      sidebar.contains(document.activeElement);
    application.classList.remove("menu-open");
    menuButton.setAttribute("aria-expanded", "false");
    if (restoreFocus) menuButton.focus();
  };
  const toggleMenu = () => {
    const open = application.classList.toggle("menu-open");
    menuButton.setAttribute("aria-expanded", String(open));
    if (open) sidebar.querySelector("[data-route]").focus();
  };
  const resendForm = document.querySelector("[data-resend-verification]");
  const setMode = (mode) => {
    const register = mode === "register";
    resendForm.hidden = true;
    document.querySelector("[data-reset-password]").hidden = true;
    document.querySelector("[data-reset-request]").hidden = true;
    document.querySelector("[data-login-form]").hidden = register;
    document.querySelector("[data-register-form]").hidden = !register;
    document.querySelectorAll("[data-auth-mode]").forEach((button) => {
      const active = button.dataset.authMode === mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    });
    document.querySelector("[data-auth-title]").textContent = register
      ? "계정을 만들어요"
      : "다시 만나서 반가워요";
    document.querySelector("[data-auth-subtitle]").textContent = register
      ? "가입 후 이메일 인증이 필요할 수 있어요."
      : "계속하려면 로그인하세요.";
    feedback(
      register ? "인증 메일을 받을 주소를 입력하세요." : "API Gateway에 연결합니다.",
    );
  };
  let finder;
  let weekPanel;
  let requestedDay;
  let openingSlot = false;
  const useOpenSlot = (draft) => {
    if (Object.keys(state.draft).length && !confirm("기존 일정 초안을 지우고 선택한 시간으로 새 초안을 만들까요?")) return;
    state.draft = { ...draft };
    state.createKey = null;
    state.createFingerprint = null;
    state.createKeyAt = 0;
    openingSlot = true;
    location.hash = "#create";
  };
  let quietEditor;
  const render = () => {
    const route = currentRoute();
    const quietFocus = quietEditor?.form.contains(document.activeElement) ? document.activeElement : null;
    if (route !== "settings" && quietEditor) {
      quietEditor.invalidate();
      quietEditor = null;
    }
    if (weekPanel && (route !== "dashboard" || weekPanel.timezone !== displayTimezone)) {
      weekPanel.destroy();
      weekPanel = null;
    }
    if (finder && (route !== "schedules" || finder.timezone !== displayTimezone)) {
      finder.reset();
      finder = null;
    }
    const titleFocused = document.activeElement === view.querySelector("[data-schedule-form] [name=title]");
    if (route === "create" && Date.now() - state.reminderAvailabilityAt > 60000 && !state.reminderAvailabilityLoading) void refreshReminderAvailability();
    if (route === "edit" && !state.editingId) {
      location.hash = "#schedules";
      return;
    }
    document
      .querySelectorAll("[data-route]")
      .forEach((link) =>
        link.classList.toggle("is-active", link.dataset.route === route),
      );
    document.querySelector("[data-page-kicker]").textContent = titles[route][0];
    document.querySelector("[data-page-title]").textContent = titles[route][1];
    view.innerHTML =
      route === "extract"
        ? extractView(state)
        : route === "settings"
          ? settingsView(state)
        : route === "schedules"
        ? schedulesView(state)
        : route === "create" || route === "edit"
          ? createView(route === "edit" ? state.editDraft : state.draft, route === "edit", { ready: isTelegramReminderReady(), message: reminderAvailabilityMessage() })
        : dashboardView(state);
    if (route === "schedules") {
      const session = auth.sessionVersion;
      finder ??= availabilityPanel({
        timezone: displayTimezone, zones: displayZones, schedules, auth, choose: useOpenSlot,
        isCurrent: () => currentRoute() === "schedules" && session === auth.sessionVersion && !application.hidden,
      });
      view.querySelector(".page-heading").after(finder.panel);
      if (requestedDay) {
        finder.openDate(requestedDay.date, requestedDay.timezone);
        requestedDay = null;
      }
      view.querySelector("section.card")?.insertAdjacentHTML("afterbegin", `<div class="form-actions calendar-files" aria-label="iCalendar 가져오기 및 내보내기"><label class="field"><span>iCalendar 파일 (.ics, 최대 1 MiB)</span><input type="file" accept=".ics,text/calendar" data-ics-file></label><button class="btn btn-secondary" type="button" data-ics-export ${state.period?.source && (state.periodLoading || state.periodError) ? "disabled" : ""}>iCalendar 내보내기</button><small>${state.period ? "조회 기간" : "오늘부터 90일"} · 출처 ${sourceLabels[state.period?.source] || "전체"} (검색어·상태 제외)</small></div>${state.icsError ? `<p class="alert error" role="alert">${escapeHtml(state.icsError)}</p>` : ""}`);
      view.querySelector("[data-ics-export]")?.addEventListener("click", exportICS);
      state.importer.mount(view.querySelector("[data-ics-file]"));
    }
    const currentForm = view.querySelector("[data-schedule-form]");
    if (currentForm && state.formRoute !== route) {
      state.formRoute = route;
      state.formBaseline = JSON.stringify({ ...Object.fromEntries(new FormData(currentForm)), all_day: currentForm.elements.all_day.checked });
      state.formDirty = openingSlot && route === "create";
      if (state.formDirty) {
        state.formBaseline = "";
        currentForm.elements.title.focus();
      }
      openingSlot = false;
    }
    if (currentForm && titleFocused) currentForm.elements.title.focus();
    view
      .querySelector("[data-reload]")
      ?.addEventListener("click", () => loadSchedules());
    view.querySelector("[data-toggle-past]")?.addEventListener("click", () => { state.showPast = !state.showPast; state.page = 0; state.listRange = null; state.listNextCursor = null; loadSchedules(); });
    view.querySelector("[data-display-timezone]")?.addEventListener("change", (event) => { displayTimezone = event.target.value; state.listRange = null; state.listNextCursor = null; if (state.period) loadPeriod(); else loadSchedules(); });
    view.querySelector("[data-refresh-list]")?.addEventListener("click", () => loadSchedules());
    view.querySelectorAll("[data-page]").forEach((button) => button.addEventListener("click", () => { state.page += button.dataset.page === "next" ? 1 : -1; render(); }));
    view.querySelector("[data-period-form]")?.addEventListener("submit", selectPeriod);
    view.querySelectorAll("[data-calendar-mode]").forEach((button) => button.addEventListener("click", () => { state.calendarMode = button.dataset.calendarMode; showCalendarWindow(); }));
    view.querySelectorAll("[data-calendar-nav]").forEach((button) => button.addEventListener("click", () => {
      if (button.dataset.calendarNav === "today") state.calendarDate = new Date();
      else { const next = new Date(state.calendarDate); const amount = button.dataset.calendarNav === "next" ? 1 : -1; if (state.calendarMode === "month") next.setMonth(next.getMonth() + amount); else next.setDate(next.getDate() + amount * (state.calendarMode === "week" ? 7 : 1)); state.calendarDate = next; }
      showCalendarWindow();
    }));
    view.querySelector("[data-load-more]")?.addEventListener("click", () => state.period ? loadPeriod(true) : loadSchedules(true));
    view.querySelectorAll("[data-select-schedule]").forEach((checkbox) => checkbox.addEventListener("change", () => {
      if (checkbox.checked) state.selectedScheduleIds.add(checkbox.dataset.selectSchedule);
      else state.selectedScheduleIds.delete(checkbox.dataset.selectSchedule);
      const bulkButton = view.querySelector("[data-delete-selected]");
      if (bulkButton) { bulkButton.disabled = state.selectedScheduleIds.size === 0; bulkButton.textContent = `선택한 일정 삭제 (${state.selectedScheduleIds.size})`; }
    }));
    view.querySelector("[data-delete-selected]")?.addEventListener("click", bulkDeleteSchedules);
    view.querySelector("[data-clear-period]")?.addEventListener("click", () => { state.period = null; state.periodLoading = false; state.selectedScheduleIds.clear(); state.periodItems = []; state.nextCursor = null; state.periodError = ""; state.page = 0; render(); });
    view.querySelectorAll("[data-detail-id]").forEach((button) => button.addEventListener("click", showDetail));
    if (route === "dashboard") {
      const session = auth.sessionVersion;
      weekPanel ??= weekReviewPanel({
        timezone: displayTimezone, schedules, showDetail,
        today: () => localDateKey(new Date(), displayTimezone),
        isCurrent: () => currentRoute() === "dashboard" && session === auth.sessionVersion && !application.hidden,
        findTime: (date, timezone) => {
          requestedDay = { date, timezone };
          location.hash = "#schedules";
        },
      });
      view.querySelector(".page-heading").after(weekPanel.panel);
    }
    view
      .querySelector("[data-schedule-form]")
      ?.addEventListener("submit", saveSchedule);
    view.querySelector("[data-preview-recurrence]")?.addEventListener("click", previewRecurrence);
    view.querySelector("[data-extract-form]")?.addEventListener("submit", extractSchedules);
    view.querySelector("[data-extract-form] [name=api_key]")?.addEventListener("input", (event) => {
      state.extract.key = event.target.value;
      view.querySelector("[data-extract-form] button[type=submit]").disabled = state.extract.busy || (state.extract.keyUnavailable && !state.extract.key);
    });
    if (route === "extract") view.querySelector("[name=api_key]").value = state.extract.key;
    view.querySelector("[data-candidates-form]")?.addEventListener("submit", saveCandidates);
    state.extract.candidates.forEach((candidate, index) => {
      const fieldset = view.querySelector(`[data-candidate="${index}"]`);
      if (fieldset) Object.entries(candidate.fieldErrors || {}).forEach(([name, message]) => fieldError(fieldset, name, message));
    });
    view.querySelectorAll("[data-delete-id]").forEach((button) =>
      button.addEventListener("click", deleteSchedule),
    );
    view.querySelectorAll("[data-edit-id]").forEach((button) =>
      button.addEventListener("click", editSchedule),
    );
    view.querySelectorAll("[data-pref]").forEach((select) => select.addEventListener("change", () => {
      displayPrefs[select.dataset.pref] = select.value;
      localStorage.setItem("svc-web.display", JSON.stringify(displayPrefs));
      render();
      notify("표시 설정을 저장했습니다.");
    }));
    view.querySelector("[data-refresh-sessions]")?.addEventListener("click", loadSessions);
    view.querySelectorAll("[data-session-label]").forEach((button) => button.addEventListener("click", editSessionLabel));
    view.querySelector("[data-revoke-others]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      const sessionVersion = auth.sessionVersion;
      if (!confirm("현재 로그인 세션을 유지하고 다른 모든 세션의 토큰 갱신을 차단할까요?")) return;
      button.disabled = true;
      try { await auth.revokeOtherSessions(); if (sessionVersion !== auth.sessionVersion || application.hidden) return; notify("다른 세션의 토큰 갱신을 차단했습니다."); await loadSessions(); }
      catch (error) { if (sessionVersion !== auth.sessionVersion || application.hidden) return; button.disabled = false; notify(error.status === 409 ? "현재 인증 정보가 오래되어 다른 세션을 종료할 수 없습니다. 로그아웃한 뒤 다시 로그인하세요." : error.message, true); }
    });
    view.querySelector("[data-refresh-notifications]")?.addEventListener("click", loadNotifications);
    if (route === "settings") bindSettingsPages();
    view.querySelectorAll("[data-history-window]").forEach((button) => button.addEventListener("click", () => {
      state.notificationHistoryWindow = button.dataset.historyWindow;
      void loadNotificationHistory();
    }));
    view.querySelector("[data-connect-telegram]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget; const sessionVersion = auth.sessionVersion; button.disabled = true;
      try { const result = await notifications.connectTelegram(); if (sessionVersion !== auth.sessionVersion || application.hidden) return; const link = new URL(result.verification_url); if (link.protocol !== "https:" || link.hostname !== "t.me") throw new Error("안전하지 않은 Telegram 인증 링크입니다."); state.telegramVerificationUrl = link.href; state.telegramVerificationExpiresAt = result.expires_at; notify("Telegram 인증 링크를 만들었습니다. 링크를 열어 연결을 마치세요."); render(); }
      catch (error) { if (sessionVersion === auth.sessionVersion && !application.hidden) notify(error.status === 503 ? "알림 채널이 비활성화되어 있습니다." : error.message, true); }
      finally { if (sessionVersion === auth.sessionVersion && !application.hidden) button.disabled = false; }
    });
    view.querySelectorAll("[data-consent-id]").forEach((button) => button.addEventListener("click", async () => {
      const sessionVersion = auth.sessionVersion; button.disabled = true;
      try { await notifications.setConsent(button.dataset.consentId, button.dataset.consent === "true"); if (sessionVersion !== auth.sessionVersion || application.hidden) return; notify(button.dataset.consent === "true" ? "알림 동의를 켰습니다." : "알림 동의를 중지했습니다."); await loadNotifications(); }
      catch (error) { if (sessionVersion === auth.sessionVersion && !application.hidden) { button.disabled = false; notify(error.message, true); } }
    }));
    view.querySelectorAll("[data-remove-channel]").forEach((button) => button.addEventListener("click", async () => {
      const sessionVersion = auth.sessionVersion; if (!confirm("이 채널을 연결 해제하고 대기 중인 전송을 취소할까요?")) return; button.disabled = true;
      try { await notifications.removeChannel(button.dataset.removeChannel); if (sessionVersion !== auth.sessionVersion || application.hidden) return; notify("알림 채널 연결을 해제했습니다."); await loadNotifications(); }
      catch (error) { if (sessionVersion === auth.sessionVersion && !application.hidden) { button.disabled = false; notify(error.message, true); } }
    }));
    view.querySelectorAll("[data-test-channel]").forEach((button) => button.addEventListener("click", async () => {
      const sessionVersion = auth.sessionVersion; if (!confirm("선택한 Telegram 채널로 테스트 알림을 한 번 보낼까요?")) return; button.disabled = true;
      try { const channelId = button.dataset.testChannel; let key = state.testNotificationKeys.get(channelId); if (!key) { key = crypto.randomUUID(); state.testNotificationKeys.set(channelId, key); } const result = await notifications.sendTest(channelId, key); if (sessionVersion !== auth.sessionVersion || application.hidden) return; state.testNotificationKeys.delete(channelId); notify(`테스트 알림 요청 상태: ${result.status || "unknown"}`); await loadNotifications(); }
      catch (error) { if (sessionVersion === auth.sessionVersion && !application.hidden) { button.disabled = false; notify(error.status === 429 ? "잠시 뒤 다시 테스트해 주세요." : error.message, true); } }
    }));
    if (route === "settings") {
      const version = auth.sessionVersion;
      if (!quietEditor) {
        const editor = createQuietEditor({
          notifications, notify,
          isCurrent: () => quietEditor === editor && version === auth.sessionVersion && !application.hidden && currentRoute() === "settings",
          saved: (preferences) => {
            state.notificationPrefs = preferences;
            void loadNotifications();
          },
        });
        quietEditor = editor;
      }
      view.querySelector("[data-quiet-slot]").replaceWith(quietEditor.form);
      quietEditor.sync(state.notificationPrefs, state.account?.timezone || state.notificationPrefs?.timezone);
      quietFocus?.focus({ preventScroll: true });
    }
    view.querySelector("[data-request-verification]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      const sessionVersion = auth.sessionVersion;
      button.disabled = true;
      try { await auth.requestEmailVerification(state.account?.email); if (sessionVersion !== auth.sessionVersion || application.hidden) return; notify("인증 메일 요청을 접수했습니다. 메일을 확인하세요."); }
      catch (error) { if (sessionVersion === auth.sessionVersion && !application.hidden) notify(error.message, true); }
      finally { if (sessionVersion === auth.sessionVersion && !application.hidden) button.disabled = false; }
    });
    view.querySelector("[data-email-change-form]")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const sessionVersion = auth.sessionVersion;
      const values = Object.fromEntries(new FormData(form));
      setBusy(form, true, "요청 중…");
      try { await auth.requestEmailChange(values); if (sessionVersion !== auth.sessionVersion || application.hidden) return; resetFormFields(form); setBusy(form, false); notify("요청을 접수했습니다. 새 이메일의 인증 안내를 확인하세요."); }
      catch (error) { if (sessionVersion === auth.sessionVersion && !application.hidden) { setBusy(form, false); notify(error.message, true); } }
    });
    view.querySelector("[data-delete-account-form]")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const sessionVersion = auth.sessionVersion;
      if (!form.elements.confirm.checked || !confirm("계정 삭제를 요청할까요? 이 작업은 계정 접근을 차단합니다.")) return;
      setBusy(form, true, "요청 중…");
      try {
        const result = await auth.deleteAccount(form.elements.current_password.value);
        if (sessionVersion !== auth.sessionVersion || application.hidden) return;
        auth.clear(); clearPrivateState(); application.hidden = true; anonymous.hidden = false; setMode("login");
        document.querySelector("[data-deletion-status] [name=receipt]").value = result.deletion_receipt;
        feedback("삭제 요청을 접수했습니다. 아래 영수증으로 진행 상태를 확인할 수 있습니다.");
      } catch (error) { if (sessionVersion === auth.sessionVersion && !application.hidden) { setBusy(form, false); notify(error.message, true); } }
    });
    view.querySelector("[data-account-form]")?.addEventListener("submit", saveAccount);
    view.querySelector("[data-password-form]")?.addEventListener("submit", changePassword);
    view.querySelectorAll("[data-revoke-session]").forEach((button) => button.addEventListener("click", async () => {
      const sessionVersion = auth.sessionVersion;
      if (!confirm("이 세션의 로그인을 종료할까요? 이미 발급된 접근 토큰은 만료 전까지 유효할 수 있습니다.")) return;
      button.disabled = true;
      try { await auth.deleteSession(button.dataset.revokeSession); if (sessionVersion !== auth.sessionVersion || application.hidden) return; if (currentRoute() === "settings") { notify("세션의 갱신 권한을 종료했습니다."); await loadSessions(); } }
      catch (error) { if (sessionVersion !== auth.sessionVersion || application.hidden) return; button.disabled = false; notify(error.message, true); }
    }));
    const scheduleForm = view.querySelector("[data-schedule-form]");
    const rememberScheduleDraft = () => {
      const values = Object.fromEntries(new FormData(scheduleForm));
      values.all_day = scheduleForm.elements.all_day.checked;
      state.formDirty = JSON.stringify(values) !== state.formBaseline;
      if (currentRoute() === "edit") state.editDraft = values;
      else state.draft = values;
    };
    scheduleForm?.addEventListener("input", rememberScheduleDraft);
    scheduleForm?.addEventListener("change", rememberScheduleDraft);
    if (route === "create" && Date.now() - state.reminderAvailabilityAt > 60000 && !state.reminderAvailabilityLoading) void refreshReminderAvailability();
  };
  let extractController;
  const extractSchedules = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const draft = state.extract;
    const values = Object.fromEntries(new FormData(form));
    draft.text = values.text;
    draft.now = values.now;
    draft.timezone = values.timezone.trim();
    draft.error = "";
    form.querySelector(".alert")?.remove();
    for (const name of ["text", "now", "timezone"]) fieldError(form, name, "");
    if (!draft.text.trim() || [...draft.text].length > 10000 || new TextEncoder().encode(draft.text).length > 65536) {
      fieldError(form, "text", "원문은 공백만 입력할 수 없고 10,000자·64KiB 이하여야 합니다.");
      form.elements.text.focus();
      return;
    }
    if (!Number.isFinite(Date.parse(draft.now))) {
      fieldError(form, "now", "올바른 기준 일시를 입력하세요.");
      form.elements.now.focus();
      return;
    }
    try { new Intl.DateTimeFormat("en", { timeZone: draft.timezone }); }
    catch {
      fieldError(form, "timezone", "올바른 IANA 시간대를 입력하세요.");
      form.elements.timezone.focus();
      return;
    }
    extractController?.abort();
    extractController = new AbortController();
    const controller = extractController;
    const generation = ++draft.generation;
    const timeout = setTimeout(() => controller.abort(), 20000);
    draft.busy = true;
    draft.candidates = [];
    draft.extracted = false;
    draft.truncated = false;
    render();
    try {
      const payload = await schedules.extract({ text: draft.text, now: new Date(draft.now).toISOString(), timezone: draft.timezone, apiKey: draft.key, signal: controller.signal });
      if (!Array.isArray(payload?.candidates) || payload.candidates.length > 20) throw Object.assign(new Error("AI 응답의 후보 형식이 올바르지 않습니다. 원문을 나눠 다시 추출하세요."), { code: "invalid_ai_response" });
      if (generation !== draft.generation || currentRoute() !== "extract") return;
      draft.candidates = payload.candidates.map((data) => ({ data: data && typeof data === "object" && !Array.isArray(data) ? data : {}, selected: true, saved: false, error: candidateError(data), key: null, fingerprint: null }));
      draft.extracted = true;
      draft.truncated = payload.truncated === true;
      draft.keyUnavailable = false;
    } catch (error) {
      if (generation !== draft.generation || currentRoute() !== "extract") return;
      draft.error = error.code === "invalid_ai_response" ? error.message : controller.signal.aborted
        ? "AI 추출 시간이 초과되거나 요청이 취소되었습니다. 원문을 확인하고 다시 시도하세요."
        : error.status === 429
          ? "AI 사용량 제한에 도달했습니다. 잠시 후 다시 시도하세요."
          : error.code === "ai_key_unavailable"
            ? "AI 공용 키가 설정되지 않았습니다. 개인 키를 입력하거나 직접 일정을 만드세요."
          : error.code === "ai_upstream_unavailable"
            ? "외부 AI 서비스에 문제가 생겼습니다. 원문을 유지한 채 나중에 다시 시도하거나 직접 일정을 만드세요."
          : error.code === "ai_model_unavailable"
            ? "AI 모델을 현재 사용할 수 없습니다. 원문을 유지한 채 나중에 다시 시도하거나 직접 일정을 만드세요."
          : error.code === "extraction timed out"
            ? "AI 추출 시간이 초과됐습니다. 원문을 유지했으니 다시 시도하거나 직접 일정을 만드세요."
          : error.code === "ai_key_invalid"
            ? "개인 AI 키가 올바르지 않습니다. 키를 확인하거나 직접 일정을 만드세요."
          : error.status === 502
            ? "AI 추출 서비스를 사용할 수 없습니다. 잠시 후 다시 시도하거나 직접 일정을 만드세요."
            : scheduleFailure(error, "AI 후보를 추출하지 못했습니다.");
      draft.error = withRequestId(error, draft.error);
      draft.keyUnavailable = error.code === "ai_key_unavailable";
    } finally {
      clearTimeout(timeout);
      if (generation === draft.generation) {
        draft.busy = false;
        render();
      }
    }
  };
  const saveCandidates = async (event) => {
    event.preventDefault();
    const draft = state.extract;
    const sessionVersion = auth.sessionVersion;
    const selected = [];
    for (const fieldset of event.currentTarget.querySelectorAll("[data-candidate]")) {
      const candidate = draft.candidates[Number(fieldset.dataset.candidate)];
      if (candidate.saved) continue;
      candidate.selected = fieldset.querySelector("[name=selected]").checked;
      if (!candidate.selected) continue;
      candidate.confirmed = fieldset.querySelector("[name=confirmed]")?.checked ?? false;
      if ((candidate.data.needs_confirmation || candidate.data.issues?.includes("possible_duplicate")) && !candidate.confirmed) {
        fieldset.querySelector("[name=confirmed]").focus();
        notify("확인 필요 항목을 검토하고 직접 확정하세요.", true);
        return;
      }
      const value = (name) => fieldset.querySelector(`[name=${name}]`).value;
      const raw = { title: value("title"), start_at: value("start_at"), end_at: value("end_at"), timezone: draft.timezone, location: value("location"), description: value("description") };
      const errors = scheduleErrors(raw);
      candidate.fieldErrors = errors;
      Object.entries(errors).forEach(([name, message]) => fieldError(fieldset, name, message));
      const firstError = Object.entries(errors).find(([, message]) => message);
      if (firstError) {
        candidate.error = "후보 입력값을 확인하세요.";
        fieldset.querySelector(`[name="${firstError[0]}"]`).focus();
        return;
      }
      const schedule = {
        title: raw.title.trim(),
        timezone: draft.timezone,
        start_at: new Date(raw.start_at).toISOString(),
        end_at: raw.end_at ? new Date(raw.end_at).toISOString() : null,
        location: raw.location || null,
        description: raw.description || null,
        all_day: fieldset.querySelector("[name=all_day]").checked,
        status: "confirmed",
        source: "ai",
      };
      candidate.data = { ...candidate.data, ...schedule };
      candidate.error = "";
      const fingerprint = JSON.stringify(schedule);
      if (candidate.fingerprint !== fingerprint) {
        candidate.fingerprint = fingerprint;
        candidate.key = crypto.randomUUID();
        candidate.keyAt = Date.now();
      }
      if (Date.now() - candidate.keyAt >= 86400000) {
        candidate.error = "이 작업의 재시도 가능 시간이 지났습니다. 목록을 확인한 뒤 원문을 다시 추출해 새 작업으로 진행하세요.";
        continue;
      }
      selected.push({ candidate, schedule });
    }
    if (!selected.length) {
      render();
      return;
    }
    draft.saving = true;
    render();
    for (const { candidate, schedule } of selected) {
      try {
        await schedules.create(schedule, candidate.key);
        if (auth.sessionVersion !== sessionVersion || application.hidden) return;
        candidate.saved = true;
        candidate.selected = false;
      } catch (error) {
        if (auth.sessionVersion !== sessionVersion || application.hidden) return;
        candidate.error = error.status ? scheduleFailure(error, "저장 실패.") : "저장 결과를 확인할 수 없습니다. 목록을 확인한 뒤 같은 작업으로 다시 시도하세요.";
      }
    }
    draft.saving = false;
    render();
    if (selected.some(({ candidate }) => candidate.saved)) await loadSchedules();
  };
  let detailDialog;
  const moveOperations = new Map();
  let detailRequest = 0;
  let labelDialog;
  let sessionRequest = 0;
  let channelRequest = 0;
  let historyRequest = 0;
  let identity = 0;
  const clearPrivateState = () => {
    identity++;
    sessionRequest++;
    channelRequest++;
    historyRequest++;
    detailRequest++;
    quietEditor?.invalidate();
    quietEditor = null;
    moveOperations.clear();
    weekPanel?.destroy();
    weekPanel = null;
    requestedDay = null;
    finder?.reset();
    finder = null;
    openingSlot = false;
    detailDialog?.close();
    labelDialog?.close();
    reminderAvailabilityPromise = null;
    displayTimezone = getBrowserTimezone();
    extractController?.abort();
    extractController = null;
    state.extract.generation++;
    state.extract.key = "";
    state.extract.candidates = [];
    state.extract.text = "";
    Object.assign(state, newPrivateState());
    clearTimeout(toastTimer);
    toast.hidden = true;
    toast.textContent = "";
    for (const form of anonymous.querySelectorAll("form")) {
      resetFormFields(form);
      setBusy(form, false);
    }
    for (const details of anonymous.querySelectorAll("details")) details.open = false;
    anonymous.querySelector("[data-deletion-result]").textContent = "";
    registerForm.querySelectorAll("[data-error-for]").forEach((error) => registerError(error.dataset.errorFor, ""));
    document.querySelector("[data-timezone]").value = getBrowserTimezone();
    view.replaceChildren();
  };
  const removeInaccessibleDetail = (id) => {
    detailDialog?.close();
    state.items = state.items.filter((item) => item.id !== id);
    state.periodItems = state.periodItems.filter((item) => item.id !== id);
    if (currentRoute() === "dashboard") weekPanel?.reload();
    if (currentRoute() === "settings") void loadNotificationHistory();
    else render();
    notify(currentRoute() === "schedules" ? "일정이 삭제되었거나 접근 권한이 사라졌습니다. 목록에서 제거했습니다."
      : "일정이 삭제되었거나 접근 권한이 사라졌습니다. 목록을 다시 확인해 주세요.", true);
  };
  const showDetail = async (event) => {
    const trigger = event.currentTarget;
    const id = trigger.dataset.detailId;
    const sessionVersion = auth.sessionVersion;
    const detailVersion = ++detailRequest;
    const route = currentRoute();
    const current = () => auth.sessionVersion === sessionVersion && !application.hidden
      && detailVersion === detailRequest && route === currentRoute() && trigger.isConnected;
    const previousText = trigger.textContent;
    trigger.disabled = true;
    trigger.textContent = "조회 중…";
    let item;
    try {
      item = await schedules.get(id);
      if (item?.id !== id) throw new Error("invalid_schedule");
    } catch (error) {
      if (!current()) return;
      if (error.status === 403 || error.status === 404) removeInaccessibleDetail(id);
      else notify(scheduleFailure(error, "상세를 불러오지 못했습니다."), true);
      return;
    } finally {
      trigger.disabled = false;
      trigger.textContent = previousText;
    }
    if (!current()) return;
    detailDialog?.close();
    const dialog = document.createElement("dialog");
    detailDialog = dialog;
    dialog.className = "card form-card";
    const detailSessionVersion = auth.sessionVersion;
    const reminderRefresh = refreshReminderAvailability();
    const dialogIsCurrent = () => detailSessionVersion === auth.sessionVersion && !application.hidden && currentRoute() === route
      && detailDialog === dialog && dialog.open && dialog.isConnected;
    const historySection = scheduleNotifications(id.toLowerCase(), notifications, dialogIsCurrent, false);
    let upcomingSection = scheduleNotifications(id.toLowerCase(), notifications, dialogIsCurrent, true);
    const resetReminderPreview = () => {
      upcomingSection = scheduleNotifications(id.toLowerCase(), notifications, dialogIsCurrent, true);
      if (currentRoute() === "settings" && state.notificationHistoryWindow === "upcoming") void loadNotificationHistory();
    };
    let movePanel;
    let moveRevision;
    let moving = false;
    let detailNotice = "";
    const lockMove = (saving) => {
      moving = saving;
      for (const element of dialog.querySelectorAll("[data-add-reminder], [data-remove-reminder], [data-clone-schedule], [data-close-detail]")) {
        element.inert = saving;
      }
    };
    dialog.addEventListener("cancel", (event) => { if (moving) event.preventDefault(); });
    const refreshDetail = (latest, moved) => {
      const previewOpen = Boolean(upcomingSection.querySelector("[role=status]")?.textContent);
      item = latest;
      movePanel = null;
      detailNotice = moved ? "일정을 옮겼습니다." : "최신 일정을 불러왔습니다. 변경 내용을 확인하세요.";
      resetReminderPreview();
      draw();
      dialog.querySelector("h2").focus();
      if (previewOpen) upcomingSection.querySelector("button").click();
      weekPanel?.reload();
      void loadSchedules();
    };
    const draw = () => {
      dialog.innerHTML = `<h2>${escapeHtml(item.title)}</h2><p>표시 시간대: ${escapeHtml(displayTimezone)}<br>${item.all_day ? `\uC885\uC77C: ${escapeHtml(item.start_date || "")} ~ ${escapeHtml(item.end_date || "")} (\uC885\uB8CC\uC77C \uBBF8\uD3EC\uD568)` : `\uC2DC\uC791: ${escapeHtml(new Date(item.start_at).toLocaleString("ko-KR", { timeZone: displayTimezone }))}<br>\uC885\uB8CC: ${item.end_at ? escapeHtml(new Date(item.end_at).toLocaleString("ko-KR", { timeZone: displayTimezone })) : "없음"}`}<br>장소: ${escapeHtml(item.location || "없음")}<br>상태: ${scheduleStatuses.get(item.status) || "미확인"} · ${item.source === "ai" ? "AI \uD6C4\uBCF4\uC5D0\uC11C \uD655\uC815" : item.source === "ics" ? "iCalendar \uAC00\uC838\uC624\uAE30" : "\uC9C1\uC811 \uC785\uB825"}</p><p>${escapeHtml(item.description || "설명 없음")}</p><h3>리마인더</h3>${item.all_day ? `<p data-all-day-reminder-basis>\uC885\uC77C \uC77C\uC815 \uB9AC\uB9C8\uC778\uB354\uB294 \uD604\uC9C0 \uC2DC\uAC04 \uAE30\uC900 09:00\uC5D0 \uBC1C\uC1A1\uB429\uB2C8\uB2E4.</p>` : ""}<ul>${(item.reminders || []).map((reminder) => `<li>${reminder.minutes_before}분 전 · ${escapeHtml(reminder.channel)} <button type="button" class="btn btn-secondary" data-remove-reminder="${escapeHtml(reminder.id)}">제거</button></li>`).join("") || "<li>없음</li>"}</ul>${isTelegramReminderReady() ? `<form data-add-reminder><label class="field"><span>\uBA87 \uBD84 \uC804</span><input class="input" name="minutes_before" type="number" min="0" max="10080" value="10" required></label><p>Telegram</p><button class="btn btn-secondary" type="submit">\uB9AC\uB9C8\uC778\uB354 \uCD94\uAC00</button></form>` : `<p class="alert info" data-reminder-unavailable>${escapeHtml(reminderAvailabilityMessage())} <a href="#settings">\uC54C\uB9BC \uC124\uC815</a></p>`}<button class="btn btn-secondary" type="button" data-clone-schedule>새 일정으로 복제</button> <button class="btn btn-secondary" type="button" data-close-detail>닫기</button>`;
      dialog.querySelector("h2")?.setAttribute("tabindex", "-1");
      if (detailNotice) {
        const notice = document.createElement("p");
        notice.className = "alert info";
        notice.setAttribute("role", "status");
        notice.textContent = detailNotice;
        dialog.querySelector("h2").after(notice);
      }
      if (!movePanel || moveRevision !== item.revision) {
        moveRevision = item.revision;
        movePanel = reschedulePanel({
          item, auth, schedules, operations: moveOperations, isCurrent: dialogIsCurrent,
          lock: lockMove, refreshDetail, inaccessible: () => removeInaccessibleDetail(id),
          busy: () => Boolean(dialog.querySelector("[data-add-reminder] button:disabled, [data-remove-reminder]:disabled, [data-clone-schedule]:disabled")),
        });
      }
      if (movePanel) dialog.querySelector("h3").before(movePanel);
      if (moving) lockMove(true);
      dialog.querySelector("[data-clone-schedule]").before(upcomingSection, historySection);
      dialog.querySelector("[data-clone-schedule]").addEventListener("click", async (event) => {
        const button = event.currentTarget;
        if (!confirm("새 일정으로 복제할까요? 기존 알림 전송 이력은 복사되지 않습니다.")) return;
        let key = state.cloneKeys.get(id);
        if (!key) { key = crypto.randomUUID(); state.cloneKeys.set(id, key); }
        button.disabled = true;
        const currentVersion = auth.sessionVersion;
        try {
          const created = await schedules.clone(id, {}, key);
          if (currentVersion !== auth.sessionVersion || application.hidden || !dialog.isConnected) return;
          state.cloneKeys.delete(id);
          weekPanel?.reload();
          finder?.reset();
          dialog.close();
          notify("새 일정으로 복제했습니다.");
          if (state.period) await loadPeriod(); else await loadSchedules();
          const trigger = view.querySelector(`[data-detail-id="${CSS.escape(created.id)}"]`);
          if (trigger) await showDetail({ currentTarget: trigger });
        } catch (error) {
          if (currentVersion !== auth.sessionVersion || application.hidden || !dialog.isConnected) return;
          button.disabled = false;
          notify(error.status === 409 ? "이 일정의 알림 상태가 바뀌어 복제하지 못했습니다. 새로고침 후 다시 확인하세요." : withRequestId(error, "복제 결과를 확인하지 못했습니다. 같은 요청 키로 다시 시도하세요."), true);
        }
      });
      dialog.querySelector("[data-close-detail]").addEventListener("click", () => dialog.close());
      dialog.querySelector("[data-add-reminder]")?.addEventListener("submit", async (submit) => {
        submit.preventDefault();
        const reminderForm = submit.currentTarget;
        const button = reminderForm.querySelector("button[type=submit]");
        const minutes_before = Number(reminderForm.elements.minutes_before.value);
        button.disabled = true;
        button.textContent = "추가 중…";
        try {
          const ready = await refreshReminderAvailability();
          if (auth.sessionVersion !== sessionVersion || !dialog.isConnected) return;
          if (!ready) { draw(); return; }
          await schedules.addReminder(id, { minutes_before, channel: "telegram" });
          if (auth.sessionVersion !== sessionVersion || !dialog.isConnected) return;
          resetReminderPreview();
          item = await schedules.get(id);
          if (auth.sessionVersion !== sessionVersion || !dialog.isConnected) return;
          draw();
        } catch (error) {
          if (auth.sessionVersion !== sessionVersion || !dialog.isConnected) return;
          if (error.status === 403 || error.status === 404) return removeInaccessibleDetail(id);
          button.disabled = false;
          button.textContent = "리마인더 추가";
          notify(withRequestId(error, "리마인더 결과를 확인할 수 없습니다. 상세를 다시 열어 확인하세요."), true);
        }
      });
      dialog.querySelectorAll("[data-remove-reminder]").forEach((button) => button.addEventListener("click", async () => {
        button.disabled = true;
        button.textContent = "제거 중…";
        try {
          await schedules.deleteReminder(id, button.dataset.removeReminder);
          if (auth.sessionVersion !== sessionVersion || !dialog.isConnected) return;
          resetReminderPreview();
          item = await schedules.get(id);
          if (auth.sessionVersion !== sessionVersion || !dialog.isConnected) return;
          draw();
        } catch (error) {
          if (auth.sessionVersion !== sessionVersion || !dialog.isConnected) return;
          if (error.status === 403 || error.status === 404) return removeInaccessibleDetail(id);
          button.disabled = false;
          button.textContent = "제거";
          notify(withRequestId(error, "리마인더 제거 결과를 확인할 수 없습니다. 상세를 다시 열어 확인하세요."), true);
        }
      }));
    };
    draw();
    document.body.append(dialog);
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (detailDialog === dialog) detailDialog = null;
      if (application.hidden) return;
      const target = trigger.isConnected ? trigger : view.querySelector(`[data-detail-id="${CSS.escape(id)}"]`);
      if (target) target.focus();
      else {
        const heading = view.querySelector("h1");
        heading?.setAttribute("tabindex", "-1");
        heading?.focus();
      }
    });
    dialog.showModal();
    const heading = dialog.querySelector("h2");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus();
    void reminderRefresh.then(() => {
      if (detailSessionVersion !== auth.sessionVersion || !dialog.isConnected) return;
      const active = document.activeElement;
      const button = movePanel?.contains(active) ? active :
        [historySection, upcomingSection].find((section) => section.contains(active))?.querySelector("button");
      const hadFocus = dialog.contains(active);
      draw();
      if (button) button.focus();
      else if (hadFocus) dialog.querySelector("h2")?.focus();
    });
  };
  let periodRequest = 0;
  let listRequest = 0;
  // An import can finish on another screen. Refresh cached lists without
  // replacing an unrelated form the user might be typing into.
  const renderLists = (background) => {
    if (!background || ["dashboard", "schedules"].includes(currentRoute())) render();
  };
  const loadPeriod = async (append = false, { background = false } = {}) => {
    const period = state.period;
    if (!period) return;
    const sessionVersion = auth.sessionVersion;
    const request = ++periodRequest;
    const current = () => request === periodRequest && auth.sessionVersion === sessionVersion && state.period === period && !application.hidden;
    state.periodLoading = true;
    state.periodError = "";
    renderLists(background);
    try {
      const result = await schedules.listPage({ from: zonedMidnight(period.from, displayTimezone).toISOString(), to: zonedMidnight(dateShift(period.to, 1), displayTimezone).toISOString(), timezone: displayTimezone, status: period.status, source: period.source, q: period.q, limit: 20, cursor: append ? state.nextCursor : undefined });
      if (!current()) return;
      state.periodItems = append ? [...state.periodItems, ...result.schedules] : result.schedules;
      state.nextCursor = result.nextCursor;
    } catch (error) {
      if (!current()) return;
      state.periodError = error.cause === "source_mismatch" ? error.message : scheduleFailure(error, "선택 기간의 일정을 불러오지 못했습니다.");
    } finally {
      if (!current()) return;
      state.periodLoading = false;
      renderLists(background);
    }
  };
  const selectPeriod = (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const from = form.elements.from.value;
    const to = form.elements.to.value;
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
    if (!from || !to || !Number.isFinite(days) || days < 0 || days >= 366) {
      const input = !from ? form.elements.from : form.elements.to;
      input.setCustomValidity("시작·종료 날짜를 366일 이내로 선택하세요.");
      input.reportValidity();
      input.focus();
      input.addEventListener("input", () => input.setCustomValidity(""), { once: true });
      return;
    }
    state.period = { from, to, q: form.elements.q.value.trim(), status: form.elements.status.value, source: form.elements.source.value };
    state.selectedScheduleIds.clear();
    state.periodItems = [];
    state.nextCursor = null;
    state.page = 0;
    state.calendarActive = false;
    loadPeriod();
  };
  const dateInputValue = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const showCalendarWindow = () => {
    const form = view.querySelector("[data-period-form]"); if (!form) return;
    const date = new Date(state.calendarDate); date.setHours(0, 0, 0, 0);
    let start = new Date(date); let end = new Date(date);
    if (state.calendarMode === "week") { const firstDay = Number(displayPrefs.weekStart); start.setDate(start.getDate() - ((start.getDay() - firstDay + 7) % 7)); end = new Date(start); end.setDate(end.getDate() + 6); }
    if (state.calendarMode === "month") { start = new Date(date.getFullYear(), date.getMonth(), 1); end = new Date(date.getFullYear(), date.getMonth() + 1, 0); }
    form.elements.from.value = dateInputValue(start); form.elements.to.value = dateInputValue(end);
    state.period = { from: form.elements.from.value, to: form.elements.to.value, q: form.elements.q.value.trim(), status: form.elements.status.value, source: form.elements.source.value };
    state.selectedScheduleIds.clear();
    state.periodItems = []; state.nextCursor = null; state.calendarActive = true; loadPeriod();
  };
  const loadSchedules = async (append = false, { background = false } = {}) => {
    if (!append) finder?.reset();
    const sessionVersion = auth.sessionVersion;
    const request = ++listRequest;
    const current = () => request === listRequest && auth.sessionVersion === sessionVersion && !application.hidden;
    const initialPeriodRequest = periodRequest;
    state.loading = true;
    state.error = "";
    renderLists(background);
    try {
      if (!state.listRange || !append) {
        const today = localDateKey(new Date(), displayTimezone);
        const from = state.showPast ? dateShift(today, -183) : today;
        const to = dateShift(today, state.showPast ? 183 : 90);
        state.listRange = { from: zonedMidnight(from, displayTimezone).toISOString(), to: zonedMidnight(to, displayTimezone).toISOString() };
        if (!append) state.listNextCursor = null;
      }
      const result = await schedules.listPage({ ...state.listRange, timezone: displayTimezone, limit: 20, cursor: append ? state.listNextCursor : undefined });
      if (!current()) return;
      state.items = append ? [...state.items, ...result.schedules] : result.schedules;
      state.listNextCursor = result.nextCursor;
    } catch (error) {
      if (!current()) return;
      state.items = [];
      state.error = scheduleFailure(error, "일정을 불러오지 못했습니다.");
    } finally {
      if (!current()) return;
      state.loading = false;
      if (state.period && initialPeriodRequest === periodRequest) await loadPeriod(false, { background });
      else renderLists(background);
    }
  };
  const editSessionLabel = (event) => {
    const id = event.currentTarget.dataset.sessionLabel;
    const session = state.sessions.find((row) => row.family_id === id);
    if (!session || labelDialog?.open) return;
    const version = auth.sessionVersion;
    const dialog = document.createElement("dialog");
    labelDialog = dialog;
    dialog.className = "card form-card session-label-dialog";
    dialog.setAttribute("aria-labelledby", "session-label-title");
    dialog.innerHTML = `<form data-label-form novalidate>
      <h2 id="session-label-title">로그인 세션 별명</h2>
      <p>${session.is_current ? "현재 세션" : "다른 세션"} · ${escapeHtml(new Date(session.created_at).toLocaleString("ko-KR"))} 로그인</p>
      <label class="field"><span>별명</span><input class="input" name="label" type="text" autocomplete="off" required
        placeholder="예) 회사 노트북" aria-describedby="label-help label-error" autofocus></label>
      <p class="muted" id="label-help">이 로그인에만 표시됩니다. 최대 40자까지 입력하세요.</p>
      <p id="label-error" role="alert" class="alert error" hidden></p>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary">저장</button>
        <button type="button" class="btn btn-secondary" data-cancel>취소</button>
        ${session.label ? '<button type="button" class="btn btn-secondary" data-clear-label>별명 삭제</button>' : ""}
      </div></form>`;
    const form = dialog.querySelector("form");
    const input = form.elements.label;
    input.value = session.label || "";
    const error = form.querySelector("[role=alert]");
    let saving = false;
    const showError = (message) => {
      error.textContent = message;
      error.hidden = false;
      input.setAttribute("aria-invalid", "true");
    };
    const save = async (label) => {
      if (saving || version !== auth.sessionVersion) return;
      if (label !== null && (!label || [...label].length > 40 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(input.value))) {
        showError("별명은 제어 문자를 제외하고 1~40자로 입력하세요.");
        input.focus();
        return;
      }
      saving = true;
      error.hidden = true;
      input.removeAttribute("aria-invalid");
      for (const field of form.elements) field.disabled = true;
      setBusy(form, true, "저장 중…");
      try {
        const result = await auth.setSessionLabel(id, label);
        if (version !== auth.sessionVersion || application.hidden || !dialog.open) return;
        if (result?.family_id !== id || result.label !== label) throw new Error("invalid_response");
        const updated = state.sessions.find((row) => row.family_id === id);
        if (updated) updated.label = label;
        const button = Array.from(view.querySelectorAll("[data-session-label]")).find((item) => item.dataset.sessionLabel === id);
        if (button) {
          button.closest("li").querySelector("[data-session-name]").textContent = label || "로그인 세션";
          button.textContent = label ? "별명 수정" : "별명 추가";
        }
        dialog.close();
        button?.focus();
        notify(label ? "세션 별명을 저장했습니다." : "세션 별명을 삭제했습니다.");
      } catch (reason) {
        if (version !== auth.sessionVersion || application.hidden || !dialog.open) return;
        if (reason.status === 404) {
          dialog.close();
          notify("세션을 찾지 못해 목록을 다시 불러옵니다.", true);
          void loadSessions();
        } else {
          showError(reason.status === 400 ? "별명을 확인해 주세요." : "저장 결과를 확인할 수 없습니다. 잠시 후 다시 시도하세요.");
        }
      } finally {
        saving = false;
        setBusy(form, false);
        for (const field of form.elements) field.disabled = false;
        if (dialog.open) input.focus();
      }
    };
    form.addEventListener("submit", (event) => { event.preventDefault(); void save(input.value.trim()); });
    form.querySelector("[data-clear-label]")?.addEventListener("click", () => void save(null));
    form.querySelector("[data-cancel]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (labelDialog === dialog) labelDialog = undefined;
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  };
  const loadSessions = async () => {
    const version = auth.sessionVersion;
    const request = ++sessionRequest;
    const current = () => version === auth.sessionVersion && !application.hidden && request === sessionRequest;
    state.sessionsLoading = true;
    state.sessionsError = "";
    render();
    try {
      const payload = await auth.listSessions();
      if (!current()) return;
      state.sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
    } catch (error) {
      if (current()) state.sessionsError = error.message;
    } finally {
      if (current()) {
        state.sessionsLoading = false;
        if (currentRoute() === "settings") render();
      }
    }
  };
  const loadAccount = async () => {
    const sessionVersion = auth.sessionVersion;
    try { const account = await auth.getAccount(); if (sessionVersion === auth.sessionVersion && !application.hidden) state.account = account; }
    catch (error) { if (sessionVersion === auth.sessionVersion && !application.hidden) { state.account = null; notify(error.message, true); } }
    finally { if (sessionVersion === auth.sessionVersion && !application.hidden && currentRoute() === "settings") render(); }
  };
  const bindSettingsPages = () => {
    const page = state.notificationPage;
    if (!page) return;
    bindPreviewPages(view.querySelector("[data-history-results]"), page, notifications, undefined,
      () => currentRoute() === "settings" && !application.hidden && state.notificationPage === page,
      (next) => { state.notificationPage = next; renderHistory(); });
  };
  const renderHistory = () => {
    if (currentRoute() !== "settings") return;
    const content = view.querySelector("[data-history-results]");
    if (!content) return;
    for (const button of view.querySelectorAll("[data-history-window]")) {
      button.setAttribute("aria-pressed", String(button.dataset.historyWindow === state.notificationHistoryWindow));
    }
    content.innerHTML = historyView(state);
    bindSettingsPages();
    content.querySelectorAll("[data-detail-id]").forEach((button) => button.addEventListener("click", showDetail));
  };
  const loadNotificationHistory = async () => {
    const version = auth.sessionVersion;
    const request = ++historyRequest;
    const upcoming = state.notificationHistoryWindow === "upcoming";
    const current = () => version === auth.sessionVersion && !application.hidden && request === historyRequest;
    state.notificationHistoryLoading = true;
    state.notificationHistoryError = "";
    state.notificationHistory = [];
    state.notificationPage = null;
    renderHistory();
    try {
      const result = upcoming ? await notifications.upcoming() : await notifications.recent();
      if (!current()) return;
      if (result.view) state.notificationPage = { ...result, positions: [] };
      else state.notificationHistory = result.notifications;
    } catch (error) {
      if (!current()) return;
      state.notificationHistoryError = upcoming
        ? "예정 알림을 확인할 수 없습니다. 잠시 후 다시 시도하세요."
        : error.code === "history_incomplete" ? "알림 기록 일부를 확인할 수 없습니다. 나중에 다시 시도하세요." : "알림 기록을 불러오지 못했습니다.";
    } finally {
      if (current()) {
        state.notificationHistoryLoading = false;
        renderHistory();
      }
    }
  };
  const loadNotifications = async () => {
    const version = auth.sessionVersion;
    const request = ++channelRequest;
    state.channelsLoading = true;
    state.channelsError = "";
    const history = loadNotificationHistory();
    if (currentRoute() === "settings") render();
    const [capabilities, channels, prefs] = await Promise.allSettled([
      notifications.capabilities(), notifications.listChannels(), notifications.getPreferences(),
    ]);
    if (version !== auth.sessionVersion || application.hidden || request !== channelRequest) return;
    state.notifyCapabilities = capabilities.status === "fulfilled" ? capabilities.value : null;
    state.channels = channels.status === "fulfilled" && Array.isArray(channels.value?.channels) ? channels.value.channels : [];
    state.notificationPrefs = prefs.status === "fulfilled" ? prefs.value : null;
    if (capabilities.status === "rejected") state.channelsError = capabilities.reason?.status === 503
      ? "알림 채널 설정이 완료되지 않아 사용할 수 없습니다." : "알림 서비스의 상태를 확인하지 못했습니다.";
    if (channels.status === "rejected") state.channelsError ||= "알림 채널을 현재 사용할 수 없습니다.";
    if (prefs.status === "rejected") state.channelsError ||= "알림 설정을 불러오지 못했습니다.";
    state.channelsLoading = false;
    if (currentRoute() === "settings") render();
    await history;
  };
  const isTelegramReminderReady = () => !state.reminderAvailabilityLoading && Date.now() - state.reminderAvailabilityAt <= 60000 && state.notifyCapabilities?.delivery_enabled === true && state.notifyCapabilities?.channels?.telegram?.configured === true && state.notifyCapabilities?.channels?.telegram?.available === true && state.channels.some((channel) => channel.channel === "telegram" && channel.verified === true && channel.consent === true);
  const reminderAvailabilityMessage = () => {
    if (state.reminderAvailabilityLoading) return "\uC54C\uB9BC \uCC44\uB110 \uC5F0\uACB0 \uC0C1\uD0DC\uB97C \uD655\uC778\uD558\uACE0 \uC788\uC2B5\uB2C8\uB2E4.";
    if (state.reminderAvailabilityError) return "\uC54C\uB9BC \uC11C\uBE44\uC2A4\uB97C \uD655\uC778\uD560 \uC218 \uC5C6\uC5B4 \uB9AC\uB9C8\uC778\uB354\uB97C \uC124\uC815\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4. \uC77C\uC815\uC740 \uB9CC\uB4E4 \uC218 \uC788\uC2B5\uB2C8\uB2E4.";
    if (!state.notifyCapabilities?.delivery_enabled || !state.notifyCapabilities?.channels?.telegram?.configured || !state.notifyCapabilities?.channels?.telegram?.available) return "Telegram \uC54C\uB9BC \uC804\uB2EC\uC774 \uD604\uC7AC \uBE44\uD65C\uC131\uD654\uB418\uC5B4 \uC788\uC2B5\uB2C8\uB2E4.";
    const telegram = state.channels.find((channel) => channel.channel === "telegram" && channel.verified === true);
    if (!telegram) return "\uC54C\uB9BC \uC124\uC815\uC5D0\uC11C Telegram\uC744 \uC5F0\uACB0\uD558\uACE0 \uC778\uC99D\uD558\uC138\uC694.";
    if (!telegram.consent) return "\uC54C\uB9BC \uC124\uC815\uC5D0\uC11C Telegram \uC54C\uB9BC \uB3D9\uC758\uB97C \uCF1C\uC138\uC694.";
    return "Telegram \uC5F0\uACB0, \uC778\uC99D \uBC0F \uB3D9\uC758\uAC00 \uD655\uC778\uB418\uC5C8\uC2B5\uB2C8\uB2E4.";
  };
  let reminderAvailabilityPromise;
  const refreshReminderAvailability = () => {
    if (reminderAvailabilityPromise) return reminderAvailabilityPromise;
    const sessionVersion = auth.sessionVersion;
    state.reminderAvailabilityLoading = true;
    state.reminderAvailabilityError = "";
    const pending = Promise.allSettled([notifications.capabilities(), notifications.listChannels()]).then(([capabilities, channels]) => {
      if (sessionVersion !== auth.sessionVersion || application.hidden) return false;
      if (capabilities.status === "fulfilled" && channels.status === "fulfilled") {
        state.notifyCapabilities = capabilities.value;
        state.channels = Array.isArray(channels.value?.channels) ? channels.value.channels : [];
      } else {
        state.notifyCapabilities = capabilities.status === "fulfilled" ? capabilities.value : null;
        state.channels = channels.status === "fulfilled" && Array.isArray(channels.value?.channels) ? channels.value.channels : [];
        state.reminderAvailabilityError = "notify_unavailable";
      }
      state.reminderAvailabilityAt = Date.now();
      state.reminderAvailabilityLoading = false;
      if (currentRoute() === "create") render();
      return isTelegramReminderReady();
    }).finally(() => { if (reminderAvailabilityPromise === pending) reminderAvailabilityPromise = null; });
    reminderAvailabilityPromise = pending;
    return pending;
  };
  const saveAccount = async (event) => {
    event.preventDefault();
    const sessionVersion = auth.sessionVersion;
    const form = event.currentTarget;
    const display_name = form.elements.display_name.value.trim();
    const timezone = form.elements.timezone.value.trim();
    if (!display_name || [...display_name].length > 100 || !timezone || [...timezone].length > 64) return notify("이름과 시간대를 확인하세요.", true);
    try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
    catch { form.elements.timezone.focus(); return notify("올바른 IANA 시간대를 입력하세요.", true); }
    setBusy(form, true, "저장 중…");
    try {
      const previousTimezone = state.account?.timezone;
      const account = await auth.updateAccount({ display_name, timezone });
      if (sessionVersion !== auth.sessionVersion || application.hidden) return;
      state.account = account;
      notify("계정 정보를 저장했습니다.");
      if (account.timezone !== previousTimezone) await loadNotifications();
      else render();
    }
    catch (error) { if (sessionVersion !== auth.sessionVersion || application.hidden) return; setBusy(form, false); notify(error.message, true); }
  };
  const changePassword = async (event) => {
    event.preventDefault();
    const sessionVersion = auth.sessionVersion;
    const form = event.currentTarget;
    const current_password = form.elements.current_password.value;
    const new_password = form.elements.new_password.value;
    if ([...new_password].length < 12 || [...new_password].length > 128) return notify("새 비밀번호는 12~128자여야 합니다.", true);
    setBusy(form, true, "변경 중…");
    try {
      await auth.changePassword({ current_password, new_password });
      if (sessionVersion !== auth.sessionVersion || application.hidden) return;
      auth.clear();
      clearPrivateState();
      application.hidden = true;
      anonymous.hidden = false;
      setMode("login");
      feedback("비밀번호를 변경했습니다. 보안을 위해 다시 로그인하세요.");
    } catch (error) { if (sessionVersion !== auth.sessionVersion || application.hidden) return; setBusy(form, false); notify(error.status === 401 ? "현재 비밀번호를 확인하세요." : error.status === 400 ? "새 비밀번호 정책을 확인하세요." : error.message, true); }
  };
  let restoring = false;
  const openApp = async (restore = false) => {
    if (restore) {
      const start = identity;
      restoring = true;
      try {
        const pair = await auth.refresh();
        if (!pair || !restoring || start !== identity) return;
      } catch (error) {
        // AuthClient owns token invalidation. An earlier refresh must never
        // clear a later login or reopen the app after a logout.
        if (restoring && start === identity) feedback(error.message, "error");
        return;
      } finally {
        restoring = false;
      }
      clearPrivateState();
    }
    anonymous.hidden = true;
    application.hidden = false;
    closeMenu();
    if (!location.hash) location.hash = "#dashboard";
    const version = auth.sessionVersion;
    await loadSchedules();
    if (version !== auth.sessionVersion || application.hidden) return;
    if (currentRoute() === "settings") { await Promise.all([loadSessions(), loadAccount(), loadNotifications()]); }
  };
  const editSchedule = (event) => {
    const item = [...state.periodItems, ...state.items].find((schedule) => schedule.id === event.currentTarget.dataset.editId);
    if (!item) return;
    if (state.editingId !== item.id) { state.editKey = null; state.editFingerprint = null; }
    state.editingId = item.id;
    state.formDirty = false;
    const timezone = item.timezone || getBrowserTimezone();
    state.editDraft = { ...item, timezone, start_at: item.all_day && item.start_date ? `${item.start_date}T00:00` : localDateTimeInZone(item.start_at, timezone), end_at: item.end_at ? localDateTimeInZone(item.end_at, timezone) : "" };
    // Let hashchange render once so early edits aren't mistaken for navigation away.
    location.hash = "#edit";
  };
  const exportICS = async () => {
    const sessionVersion = auth.sessionVersion;
    try {
      const today = localDateKey(new Date(), displayTimezone);
      const fromDate = state.period?.from || today;
      const toDate = state.period ? dateShift(state.period.to, 1) : dateShift(today, 90);
      if (toDate <= fromDate || Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`) > 366 * 86400000) throw new Error("내보내기 기간은 1~366일이어야 합니다.");
      const content = await schedules.exportICS({ timezone: displayTimezone, source: state.period?.source, from: zonedMidnight(fromDate, displayTimezone).toISOString(), to: zonedMidnight(toDate, displayTimezone).toISOString() });
      if (sessionVersion !== auth.sessionVersion || application.hidden) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([content], { type: "text/calendar;charset=utf-8" }));
      link.download = `schedules-${fromDate}-${toDate}.ics`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      state.icsError = "";
    } catch (error) { if (sessionVersion === auth.sessionVersion) state.icsError = error.cause === "source_mismatch" ? error.message : scheduleFailure(error, "iCalendar 내보내기를 완료하지 못했습니다."); }
    render();
  };
  const previewRecurrence = async (event) => {
    const form = event.currentTarget.closest("form");
    const draft = currentRoute() === "edit" ? state.editDraft : state.draft;
    const sessionVersion = auth.sessionVersion;
    try {
      const values = Object.fromEntries(new FormData(form));
      const body = scheduleChangesFromForm(form, values);
      if (!body.recurrence) throw Object.assign(new Error("미리보기 전에 반복 규칙을 선택하세요."), { field: "recurrence_frequency" });
      Object.assign(draft, values, { recurrence: body.recurrence, recurrence_preview: null, recurrence_preview_error: "" });
      render();
      draft.recurrence_preview = await schedules.previewRecurrence(body);
      if (sessionVersion !== auth.sessionVersion || application.hidden) return;
    } catch (error) {
      if (sessionVersion !== auth.sessionVersion || application.hidden) return;
      draft.recurrence_preview_error = error.field ? error.message : scheduleFailure(error, "반복 미리보기를 불러오지 못했습니다.");
    }
    render();
  };
  const saveSchedule = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const sessionVersion = auth.sessionVersion;
    if (form.querySelector("button[type=submit]").disabled) return;
    const values = Object.fromEntries(new FormData(form));
    const editing = currentRoute() === "edit";
    if (editing) state.editDraft = values;
    else state.draft = values;
    form.querySelector(".alert")?.remove();
    const errors = scheduleErrors(values);
    Object.entries(errors).forEach(([name, message]) => fieldError(form, name, message));
    const invalid = Object.entries(errors).find(([, message]) => message);
    if (invalid) {
      form.querySelector(`[name="${invalid[0]}"]`).focus();
      return;
    }
    let changes;
    try { changes = scheduleChangesFromForm(form, values); if (editing) delete changes.recurrence; }
    catch (error) {
      fieldError(form, error.field, error.message);
      form.elements.namedItem(error.field)?.focus();
      return;
    }
    if (!editing && values.reminder_minutes) {
      const reminderReady = await refreshReminderAvailability();
      if (auth.sessionVersion !== sessionVersion || application.hidden) return;
      if (!reminderReady) { render(); notify(reminderAvailabilityMessage(), true); return; }
    }
    setBusy(form, true, "저장 중…");
    try {
      if (editing) {
        const original = [...state.periodItems, ...state.items].find((item) => item.id === state.editingId);
        const fingerprint = JSON.stringify(changes);
        if (state.editFingerprint !== fingerprint) {
          state.editFingerprint = fingerprint;
          state.editKey = crypto.randomUUID();
          state.editKeyAt = Date.now();
        }
        if (Date.now() - state.editKeyAt >= 86400000) {
          const expired = new Error("중복 방지 시간이 지났습니다. 목록에서 현재 일정을 확인한 뒤 새 수정 작업을 시작하세요.");
          expired.code = "expired_key";
          throw expired;
        }
        await schedules.update(state.editingId, changes, state.editKey, original?.revision);
        if (auth.sessionVersion !== sessionVersion || application.hidden) return;
        await schedules.get(state.editingId);
        if (auth.sessionVersion !== sessionVersion || application.hidden) return;
        state.editDraft = {};
        state.editingId = null;
        state.editKey = null;
        state.editFingerprint = null;
      } else {
        const schedule = { ...changes, source: "manual", ...(values.reminder_minutes && isTelegramReminderReady() ? { reminders: [{ minutes_before: Number(values.reminder_minutes), channel: "telegram" }] } : {}) };
        const fingerprint = JSON.stringify(schedule);
        if (state.createFingerprint !== fingerprint) {
          state.createFingerprint = fingerprint;
          state.createKey = crypto.randomUUID();
          state.createKeyAt = Date.now();
        }
        if (Date.now() - state.createKeyAt >= 86400000) {
          const expired = new Error("중복 방지 시간이 지났습니다. 목록을 확인하고 새 일정으로 다시 입력하세요.");
          expired.code = "expired_key";
          throw expired;
        }
        const created = await schedules.create(schedule, state.createKey);
        if (auth.sessionVersion !== sessionVersion || application.hidden) return;
        await schedules.get(created.id);
        if (auth.sessionVersion !== sessionVersion || application.hidden) return;
        state.draft = {};
        state.createKey = null;
        state.createKeyAt = 0;
        state.createFingerprint = null;
      }
      notify("일정이 저장되었습니다.");
      state.formDirty = false;
      location.hash = "#schedules";
      await loadSchedules();
    } catch (error) {
      if (auth.sessionVersion !== sessionVersion || application.hidden) return;
      setBusy(form, false);
      const alert = document.createElement("div");
      alert.className = "alert error";
      alert.setAttribute("role", "alert");
      alert.textContent = withRequestId(error, error.code === "expired_key" ? error.message : error.status === 412 ? "다른 변경 사항이 먼저 저장됐습니다. 최신 일정을 불러와 다시 수정하세요." : error.status === 428 ? "최신 일정 버전이 없어 저장할 수 없습니다. 새로고침한 뒤 다시 시도하세요." : error.status === 422 ? "해당 시간은 시간대에서 존재하지 않거나 두 번 나타납니다. DST 선택을 확인하세요." : error.status === 409 ? "일정을 저장하지 못했습니다. 저장 내용이 충돌했습니다. 최신 목록을 확인하세요." : error.status ? scheduleFailure(error, "일정을 저장하지 못했습니다.") : `${error.name === "TimeoutError" ? "요청 시간이 초과됐습니다." : "응답을 받지 못했습니다."} 저장 여부를 확인할 수 없습니다. 목록을 확인하거나 같은 작업 결과를 다시 확인하세요.`);
      if (!error.status && error.code !== "expired_key") {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "btn btn-secondary";
        retry.textContent = "같은 작업 결과 확인";
        retry.addEventListener("click", () => form.requestSubmit());
        alert.append(" ", retry);
      }
      form.prepend(alert);
    }
  };
  const deleteSchedule = async (event) => {
    const button = event.currentTarget;
    const sessionVersion = auth.sessionVersion;
    const item = [...state.periodItems, ...state.items].find((schedule) => schedule.id === button.dataset.deleteId);
    const scope = item?.recurrence || item?.series_id ? view.querySelector('[data-series-delete-scope="' + CSS.escape(item.id) + '"]')?.value || "this" : "this";
    const action = scope === "following" ? "\uC774 \uC77C\uC815\uACFC \uC774\uD6C4 \uC77C\uC815\uC744" : "\uC774 \uC77C\uC815\uB9CC";
    if (!item || !confirm("'" + item.title + "' " + action + " \uC0AD\uC81C\uD560\uAE4C\uC694? \uC0AD\uC81C\uD558\uBA74 \uBCF5\uAD6C\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4.")) return;
    let operation = state.deleteKeys.get(item.id);
    if (!operation) {
      operation = { key: crypto.randomUUID(), at: Date.now() };
      state.deleteKeys.set(item.id, operation);
    }
    if (Date.now() - operation.at >= 86400000) {
      notify("삭제 결과를 목록에서 확인하세요. 중복 방지 시간이 지나 자동 재시도하지 않습니다.", true);
      return;
    }
    button.disabled = true;
    button.textContent = "삭제 중…";
    try {
      if (item.recurrence || item.series_id) await schedules.deleteSeriesOccurrence(item.id, operation.key, item.revision, scope);
      else await schedules.delete(item.id, operation.key);
      if (auth.sessionVersion !== sessionVersion || application.hidden) return;
      state.deleteKeys.delete(item.id);
      finder?.reset();
      const remove = (schedule) => schedule.id === item.id || (scope === "following" && item.series_id && schedule.series_id === item.series_id && schedule.occurrence_index >= item.occurrence_index);
      state.items = state.items.filter((schedule) => !remove(schedule));
      state.periodItems = state.periodItems.filter((schedule) => !remove(schedule));
      render();
      notify("일정이 삭제되었습니다.");
    } catch (error) {
      if (auth.sessionVersion !== sessionVersion || application.hidden) return;
      button.disabled = false;
      button.textContent = "삭제";
      notify(error.status ? scheduleFailure(error, "일정을 삭제하지 못했습니다.") : "삭제 결과를 확인할 수 없습니다. 목록을 새로고침한 뒤 같은 삭제 작업으로 다시 시도하세요.", true);
    }
  };
  const bulkDeleteSchedules = async (event) => {
    const button = event.currentTarget;
    const ids = [...state.selectedScheduleIds].sort();
    if (!ids.length || !confirm(`선택한 일정 ${ids.length}개를 한 번에 삭제할까요? 하나라도 삭제할 수 없으면 전체 작업이 취소됩니다.`)) return;
    const sessionVersion = auth.sessionVersion;
    const fingerprint = JSON.stringify(ids);
    if (!state.bulkDeleteOperation || state.bulkDeleteOperation.fingerprint !== fingerprint) state.bulkDeleteOperation = { fingerprint, key: crypto.randomUUID(), at: Date.now() };
    const operation = state.bulkDeleteOperation;
    if (Date.now() - operation.at >= 86400000) return notify("삭제 결과를 먼저 확인하세요. 중복 실행 방지 기간이 지났습니다.", true);
    button.disabled = true;
    button.textContent = "삭제 중…";
    try {
      await schedules.deleteMany(ids, operation.key);
      if (auth.sessionVersion !== sessionVersion || application.hidden) return;
      ids.forEach((id) => state.selectedScheduleIds.delete(id));
      state.bulkDeleteOperation = null;
      finder?.reset();
      state.items = state.items.filter((item) => !ids.includes(item.id));
      state.periodItems = state.periodItems.filter((item) => !ids.includes(item.id));
      notify(`${ids.length}개 일정을 삭제했습니다.`);
      if (state.period) await loadPeriod();
      else await loadSchedules();
    } catch (error) {
      if (auth.sessionVersion !== sessionVersion || application.hidden) return;
      button.disabled = false;
      button.textContent = `선택한 일정 삭제 (${ids.length})`;
      notify(error.status === 404 ? "선택 항목 중 일부에 접근할 수 없어 전체 삭제가 취소되었습니다." : withRequestId(error, "일괄 삭제 결과를 확인하지 못했습니다. 같은 요청 키로 다시 시도하세요."), true);
    }
  };
  document.querySelector("[data-timezone]").value = getBrowserTimezone();
  document.querySelectorAll("[data-version]").forEach((element) => {
    element.textContent = config.version;
  });
  document.documentElement.dataset.theme =
    localStorage.getItem("svc-web.theme") ||
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  document
    .querySelector("[data-theme-toggle]")
    .addEventListener("click", () => {
      const next =
        document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      localStorage.setItem("svc-web.theme", next);
    });
  menuButton.setAttribute("aria-expanded", "false");
  document
    .querySelectorAll("[data-menu-toggle]")
    .forEach((button) => button.addEventListener("click", toggleMenu));
  document
    .querySelectorAll("[data-route]")
    .forEach((link) => link.addEventListener("click", closeMenu));
  document
    .querySelectorAll("[data-auth-mode]")
    .forEach((button) =>
      button.addEventListener("click", () => setMode(button.dataset.authMode)),
    );
  document
    .querySelector("[data-login-form]")
    .addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      if (form.querySelector("button[type=submit]").disabled) return;
      if (restoring) {
        restoring = false;
        auth.clear();
      }
      const start = identity;
      setBusy(form, true, "로그인 중…");
      try {
        await auth.login(Object.fromEntries(new FormData(form)));
        setBusy(form, false);
        clearPrivateState();
        const version = auth.sessionVersion;
        await openApp();
        if (version !== auth.sessionVersion || application.hidden) return;
        notify("로그인되었습니다.");
      } catch (error) {
        if (start !== identity) return;
        setBusy(form, false);
        feedback(error.message, "error");
      }
    });
  registerForm.addEventListener("input", (event) => {
    if (event.target.name) registerError(event.target.name, "");
  });
  registerForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (registerForm.querySelector("button[type=submit]").disabled) return;
      const fields = validateRegistration();
      if (!fields) return;
      const start = identity;
      setBusy(registerForm, true, "계정 만드는 중…");
      let registration;
      try {
        registration = await auth.register(fields);
        if (start !== identity) return;
      } catch (error) {
        if (start !== identity) return;
        setBusy(registerForm, false);
        const invalidField = error.status === 400 && ({
          "Invalid email": "email",
          "Password must be 12 to 128 characters": "password",
          "Display name must be 1 to 100 characters": "display_name",
          "Invalid timezone": "timezone",
        }[error.serverMessage] || /body\/(email|password|display_name|timezone)\b/.exec(error.serverMessage)?.[1]);
        if (invalidField) {
          registerError(invalidField, withRequestId(error, "입력값을 확인하세요."));
          registerForm.elements.namedItem(invalidField).focus();
          return;
        }
        feedback(withRequestId(error, error.status === 409 || !error.status
          ? "가입 여부를 확인할 수 없습니다. 이미 가입했다면 로그인 화면에서 다시 시도하세요."
          : error.message), "error");
        return;
      }
      if (registration?.verification_required) {
        registerForm.reset();
        setBusy(registerForm, false);
        setMode("login");
        feedback("인증 메일을 보냈습니다. 메일의 안내를 마친 뒤 로그인하세요.");
        document.querySelector("[data-login-form] [name=email]").value = fields.email;
        return;
      }
      try {
        await auth.login({ email: fields.email, password: fields.password });
      } catch (error) {
        if (start !== identity) return;
        setBusy(registerForm, false);
        setMode("login");
        document.querySelector("[data-login-form] [name=email]").value = fields.email;
        feedback(withRequestId(error, "계정은 생성됐습니다. 로그인에 실패했으니 로그인 화면에서 다시 시도하세요."), "error");
        return;
      }
      setBusy(registerForm, false);
      clearPrivateState();
      const version = auth.sessionVersion;
      await openApp();
      if (version !== auth.sessionVersion || application.hidden) return;
      notify("계정을 만들고 로그인했습니다.");
    });
  document
    .querySelector("[data-logout]")
    .addEventListener("click", async () => {
      const pending = auth.logout();
      const version = auth.sessionVersion;
      clearPrivateState();
      closeMenu();
      anonymous.hidden = false;
      application.hidden = true;
      setMode("login");
      try {
        await pending;
        if (version === auth.sessionVersion && application.hidden) notify("로그아웃되었습니다.");
      } catch {
        if (version === auth.sessionVersion && application.hidden) notify("이 탭의 로그인 정보는 삭제했습니다. 서버 로그아웃 결과를 확인할 수 없습니다.", true);
      }
    });
  window.addEventListener("hashchange", () => {
    if (suppressHashChange) { suppressHashChange = false; render(); return; }
    if (state.formDirty && !confirm("저장하지 않은 변경 사항이 있습니다. 이 화면을 나가시겠습니까?")) {
      suppressHashChange = true;
      location.hash = state.lastHash;
      return;
    }
    if (state.formDirty) {
      state.formDirty = false;
      if (state.formRoute === "create") { state.draft = {}; state.createKey = null; state.createFingerprint = null; }
      if (state.formRoute === "edit") { state.editDraft = {}; state.editingId = null; state.editKey = null; state.editFingerprint = null; }
    }
    state.formRoute = "";
    state.lastHash = location.hash;
    detailDialog?.close();
    if (currentRoute() !== "settings") labelDialog?.close();
    if (currentRoute() !== "extract") {
      extractController?.abort();
      state.extract.generation++;
      state.extract.busy = false;
      state.extract.key = "";
    }
    render();
    if (currentRoute() === "settings") { loadSessions(); loadAccount(); loadNotifications(); }
  });
  window.addEventListener("beforeunload", (event) => {
    if (!state.formDirty) return;
    event.preventDefault();
    event.returnValue = "";
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeMenu();
  });
  getServiceHealth().then((payload) =>
    document.querySelectorAll("[data-status]").forEach((element) => {
      element.classList.toggle("ready", statusText(payload) === "ready");
      element.title = statusText(payload);
    }),
  );
  refreshServiceStatus();
  setInterval(refreshServiceStatus, 30000);
  document.querySelector("[data-toggle-reset]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-reset-request]");
    form.hidden = !form.hidden;
    if (!form.hidden) { form.elements.email.value = document.querySelector("[data-login-form] [name=email]").value; form.elements.email.focus(); }
  });
  document.querySelector("[data-deletion-status]")?.addEventListener("submit", async (event) => {
    event.preventDefault(); const form = event.currentTarget; const result = form.querySelector("[data-deletion-result]");
    const start = identity;
    const receipt = form.elements.receipt.value.trim();
    setBusy(form, true, "확인 중…");
    try {
      const status = await auth.getDeletionStatus(receipt);
      if (start !== identity || form.elements.receipt.value.trim() !== receipt) return;
      result.textContent = status.status === "completed" ? "계정 삭제가 완료되었습니다." : status.status === "deleting" ? "계정 삭제가 진행 중입니다." : "진행 상태를 확인할 수 없습니다.";
    } catch (error) {
      if (start === identity && form.elements.receipt.value.trim() === receipt) result.textContent = error.message;
    } finally { if (start === identity) setBusy(form, false); }
  });
  document.querySelector("[data-delete-unverified]")?.addEventListener("submit", async (event) => {
    event.preventDefault(); const form = event.currentTarget;
    if (!form.elements.confirm.checked || !confirm("입력한 계정의 삭제를 요청할까요?")) return;
    const start = identity;
    setBusy(form, true, "요청 중…");
    try {
      const result = await auth.deleteUnverifiedAccount({ email: form.elements.email.value.trim(), password: form.elements.password.value });
      if (start !== identity) return;
      resetFormFields(form);
      if (result.deletion_receipt) { document.querySelector("[data-deletion-status] [name=receipt]").value = result.deletion_receipt; feedback("요청을 접수했습니다. 영수증으로 삭제 진행 상태를 확인하세요."); }
      else feedback("요청을 접수했습니다. 입력한 계정이 확인되면 안내를 받습니다.");
    } catch (error) { if (start === identity) feedback(error.message, "error"); }
    finally { if (start === identity) setBusy(form, false); }
  });
  document.querySelector("[data-reset-request]")?.addEventListener("submit", async (event) => {
    event.preventDefault(); const form = event.currentTarget; setBusy(form, true, "요청 중…");
    const start = identity;
    try {
      await auth.requestPasswordReset(form.elements.email.value.trim());
      if (start === identity) feedback("요청을 접수했습니다. 해당 주소가 등록되어 있으면 안내 메일을 받습니다.");
    } catch (error) { if (start === identity) feedback(error.message, "error"); }
    finally { if (start === identity) setBusy(form, false); }
  });
  const showResendForm = () => {
    setMode("login");
    document.querySelector("[data-login-form]").hidden = true;
    document.querySelector("[data-auth-title]").textContent = "인증 메일 다시 받기";
    document.querySelector("[data-auth-subtitle]").textContent = "가입할 때 사용한 이메일 주소를 입력하세요.";
    resendForm.hidden = false;
    resendForm.elements.email.focus();
  };
  resendForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (resendForm.querySelector("button[type=submit]").disabled) return;
    const start = identity;
    setBusy(resendForm, true, "요청 중…");
    try {
      await auth.requestEmailVerification(resendForm.elements.email.value.trim());
      if (start !== identity) return;
      resendForm.reset();
      setMode("login");
      history.replaceState(null, "", "/");
      feedback("가입한 주소로 도착하는 새 인증 메일을 확인하세요.");
    } catch (error) { if (start === identity) feedback(error.message, "error"); }
    finally { if (start === identity) setBusy(resendForm, false); }
  });
  if (/^\/account\/resend-verification\/?$/.test(location.pathname)) {
    showResendForm();
    feedback("새 인증 메일을 요청하면 이전 링크는 만료됩니다.");
  } else if (mailLink || legacyAction) {
    setMode("login");
    const action = mailLink ? actionParams.get("action") : legacyAction;
    const token = actionParams.get(mailLink ? "token" : legacyAction);
    if (token && (action === "verify" || action === "email-change")) {
      const heading = document.querySelector("[data-auth-title]");
      const subtitle = document.querySelector("[data-auth-subtitle]");
      const loginForm = document.querySelector("[data-login-form]");
      heading.textContent = "이메일 인증 중";
      subtitle.textContent = "인증 결과를 확인하고 있습니다.";
      loginForm.hidden = true;
      feedback("이메일을 인증하고 있어요.");
      const start = identity;
      auth.confirmEmailVerification(token).then(
        () => {
          if (start !== identity) return;
          heading.textContent = "이메일 인증 완료";
          subtitle.textContent = "이제 가입한 계정으로 로그인할 수 있어요.";
          loginForm.hidden = false;
          feedback("이메일 인증을 완료했습니다. 로그인하세요.");
        },
        (error) => {
          if (start !== identity) return;
          if (error.status === 400 && action === "verify") showResendForm();
          else {
            heading.textContent = "이메일 인증을 완료하지 못했어요";
            subtitle.textContent = "메일의 링크를 다시 열어주세요.";
          }
          feedback(error.status === 400 ? "인증 링크가 만료되었거나 이미 사용되었습니다." : error.message, "error");
        },
      );
    } else if (token && action === "reset") {
      const form = document.querySelector("[data-reset-password]");
      document.querySelector("[data-login-form]").hidden = true;
      form.hidden = false;
      feedback("새 비밀번호를 입력하세요.");
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const start = identity;
        setBusy(form, true, "변경 중…");
        try {
          await auth.resetPassword(token, form.elements.new_password.value);
          if (start !== identity) return;
          auth.clear();
          clearPrivateState();
          setMode("login");
          feedback("비밀번호를 변경했습니다. 새 비밀번호로 로그인하세요.");
        } catch (error) {
          if (start !== identity) return;
          feedback(error.status === 400 ? "재설정 링크가 만료되었거나 이미 사용되었습니다." : error.message, "error");
        } finally { if (start === identity) setBusy(form, false); }
      });
    } else {
      showResendForm();
      feedback("인증 정보가 없는 링크입니다. 메일의 전체 링크를 다시 열거나 가입 인증 메일을 새로 요청하세요.", "error");
    }
  } else if (auth.hasSession()) openApp(true);
  else setMode("login");
}

if (typeof document !== "undefined") init();
