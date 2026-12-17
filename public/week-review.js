const dayNames = "일월화수목금토";
const idPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const dateAt = (date) => new Date(date + "T12:00:00Z");
function shift(date, days) {
  const start = dateAt(date);
  start.setUTCDate(start.getUTCDate() + days);
  return start.toISOString().slice(0, 10);
}
function dateLabel(date) {
  const value = dateAt(date);
  return `${value.getUTCMonth() + 1}월 ${value.getUTCDate()}일 (${dayNames[value.getUTCDay()]})`;
}
function duration(minutes) {
  if (minutes < 60) return minutes + "분";
  return Math.floor(minutes / 60) + "시간" + (minutes % 60 ? " " + (minutes % 60) + "분" : "");
}
function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)) return NaN;
  const instant = Date.parse(value);
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 19) === value.slice(0, 19) ? instant : NaN;
}
function validDay(day, expected) {
  if (day?.date !== expected || ![day.confirmed_count, day.tentative_count, day.all_day_count,
    day.busy_minutes, day.overlap_minutes].every(count)) return false;
  const timed = day.confirmed_count - day.all_day_count;
  if (timed < 0 || (!timed && day.busy_minutes) || day.overlap_minutes > day.busy_minutes ||
      !Array.isArray(day.conflicts) || day.conflicts.length > Math.min(3, timed) ||
      typeof day.has_more_conflicts !== "boolean" || (day.has_more_conflicts && day.conflicts.length !== 3)) return false;
  if (day.overlap_minutes ? day.conflicts.length < 2 : day.conflicts.length !== 0) return false;
  const seen = new Set();
  return day.conflicts.every((item) => {
    if (!item || typeof item.id !== "string" || !idPattern.test(item.id) || seen.has(item.id) ||
        typeof item.title !== "string" || !item.title.trim()) return false;
    seen.add(item.id);
    const start = timestamp(item.start_at);
    return Number.isFinite(start) && (item.end_at === null || timestamp(item.end_at) > start);
  });
}
export function checkedWeek(payload, start, timezone) {
  if (payload?.from_date !== start || payload.timezone !== timezone || !Array.isArray(payload.days)
      || payload.days.length !== 7 || !payload.days.every((day, index) => validDay(day, shift(start, index)))) {
    throw new Error("조회한 7일의 일정 정보를 확인할 수 없습니다.", { cause: "invalid_week" });
  }
  return payload.days;
}

function renderSelected(target, day, timezone, showDetail, findTime) {
  target.innerHTML = `<div class="week-selection"><div><h3></h3><p></p></div>
    <button type="button" class="btn btn-secondary" data-find-time>이 날 빈 시간 찾기</button></div>`;
  target.querySelector("h3").textContent = dateLabel(day.date) + " · 일정 시간 " + duration(day.busy_minutes);
  target.querySelector("p").textContent = `확정 ${day.confirmed_count}개 (종일 ${day.all_day_count}개 포함) · 미정 ${day.tentative_count}개`;
  target.querySelector("button").addEventListener("click", () => findTime(day.date, timezone));
  if (!day.overlap_minutes) return;
  const title = document.createElement("h4");
  title.textContent = `겹친 일정 · ${duration(day.overlap_minutes)}`;
  const list = document.createElement("ul");
  const time = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23", timeZoneName: "shortOffset",
  });
  const localTime = (instant) => {
    const p = Object.fromEntries(time.formatToParts(timestamp(instant)).map(({ type, value }) => [type, value]));
    const date = [p.year, p.month, p.day].join("-");
    const prefix = date === day.date ? "" : date + " ";
    return prefix + p.hour + ":" + p.minute + " " + p.timeZoneName;
  };
  for (const item of day.conflicts) {
    const row = document.createElement("li");
    row.innerHTML = '<div><strong></strong><p></p></div><button class="btn btn-secondary" type="button">상세</button>';
    row.querySelector("strong").textContent = item.title;
    row.querySelector("p").textContent = localTime(item.start_at) +
      (item.end_at ? " – " + localTime(item.end_at) : " · 종료 미정 (30분 반영)");
    const button = row.querySelector("button");
    button.setAttribute("aria-label", item.title + " 일정 상세");
    button.dataset.detailId = item.id;
    button.addEventListener("click", showDetail);
    list.append(row);
  }
  target.append(title, list);
  if (day.has_more_conflicts) {
    const more = document.createElement("p");
    more.textContent = "겹친 일정 중 시작이 빠른 3개만 표시합니다.";
    target.append(more);
  }
}

function renderDays(body, days, today, timezone, showDetail, findTime, selection) {
  const busy = days.reduce((sum, day) => sum + day.busy_minutes, 0);
  const overlap = days.reduce((sum, day) => sum + day.overlap_minutes, 0);
  const maximum = Math.max(1, ...days.map((day) => day.busy_minutes));
  const empty = days.every((day) => !day.confirmed_count && !day.tentative_count);
  body.innerHTML = `<div class="week-totals">
    <span>일정 시간 <strong>${duration(busy)}</strong></span>
    <span>그중 겹침 <strong>${duration(overlap)}</strong></span></div>
    <p>${empty ? "이 기간에는 확정·미정 일정이 없습니다." : "확정 일정 기준 · 종일 제외 · 종료 미정은 30분"}</p>
    <div class="week-bars" role="group" aria-label="날짜별 일정과 겹친 시간 (분)"></div>
    <p class="week-hint">단위는 분입니다. 날짜를 눌러 겹친 일정을 확인하세요.</p>
    <div class="week-selection-body" aria-live="polite"></div>`;
  const chart = body.querySelector(".week-bars");
  const select = (day) => {
    selection.date = day.date;
    for (const button of chart.children) button.setAttribute("aria-pressed", String(button.dataset.date === day.date));
    renderSelected(body.querySelector(".week-selection-body"), day, timezone, showDetail, findTime);
  };
  for (const day of days) {
    const date = dateAt(day.date);
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.date = day.date;
    if (day.date === today) button.setAttribute("aria-current", "date");
    button.setAttribute("aria-label", `${dateLabel(day.date)} 일정 시간 ${duration(day.busy_minutes)}, 겹침 ${duration(day.overlap_minutes)}, 확정 ${day.confirmed_count}개, 미정 ${day.tentative_count}개`);
    button.innerHTML = `<b>${day.busy_minutes}</b>
      <span class="week-track"><span class="week-busy"><span class="week-overlap"></span></span></span>
      <span class="week-count">${day.overlap_minutes || "–"}</span>
      <span>${day.date === today ? "오늘" : dayNames[date.getUTCDay()]}</span><b>${date.getUTCDate()}</b>`;
    const height = day.busy_minutes ? Math.max(5, day.busy_minutes / maximum * 100) : 0;
    button.querySelector(".week-busy").style.height = height + "%";
    button.querySelector(".week-overlap").style.height = day.overlap_minutes ? Math.min(100, Math.max(5, day.overlap_minutes / day.busy_minutes * 100)) + "%" : "0";
    button.addEventListener("click", () => select(day));
    chart.append(button);
  }
  select(days.find((day) => day.date === selection.date) || days.find((day) => day.overlap_minutes) || days[0]);
}

export function weekReviewPanel({ timezone, schedules, today, isCurrent, showDetail, findTime }) {
  const panel = document.createElement("section");
  panel.className = "card week-review";
  panel.setAttribute("aria-label", "7일 일정 요약");
  panel.innerHTML = `<div class="card-head"><div><h2>7일 일정 요약</h2><p></p></div>
    <div class="week-nav">
      <button type="button" class="btn btn-secondary" data-week="-7">이전 7일</button>
      <button type="button" class="btn btn-secondary" data-week="0">오늘</button>
      <button type="button" class="btn btn-secondary" data-week="7">다음 7일</button>
    </div></div><div class="week-body"></div>`;
  const body = panel.querySelector(".week-body");
  const selection = {};
  let from = today();
  let pending;
  const destroy = () => { pending?.abort(); pending = null; };
  const reload = async () => {
    destroy();
    const controller = new AbortController();
    pending = controller;
    const current = () => pending === controller && panel.isConnected && isCurrent();
    panel.querySelector(".card-head p").textContent = `${from} – ${shift(from, 6)} · ${timezone}`;
    body.innerHTML = '<p role="status">7일 일정을 불러오는 중…</p>';
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
      const payload = await schedules.weekReview(from, timezone, signal);
      if (!current()) return;
      renderDays(body, checkedWeek(payload, from, timezone), today(), timezone, showDetail, findTime, selection);
    } catch (error) {
      if (!current()) return;
      body.innerHTML = '<div class="week-failure"><p role="alert"></p><button class="btn btn-secondary" type="button">요약 다시 시도</button></div>';
      body.querySelector("p").textContent = error.code === "week_review_limit_exceeded"
        ? "일정 수가 조회 한도를 넘었습니다. 다른 기간을 선택해 주세요."
        : error.cause === "invalid_week" ? error.message : "7일 요약을 불러오지 못했습니다.";
      body.querySelector("button").addEventListener("click", reload);
    } finally {
      if (pending === controller) pending = null;
    }
  };
  for (const button of panel.querySelectorAll("[data-week]")) {
    button.addEventListener("click", () => {
      const delta = Number(button.dataset.week);
      const next = delta ? shift(from, delta) : today();
      if (next === from && pending) return;
      from = next;
      selection.date = delta ? undefined : today();
      reload();
    });
  }
  reload();
  return { panel, timezone, reload, destroy };
}
