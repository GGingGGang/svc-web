const minute = 60000;
const invalidResult = "조회 조건과 맞지 않는 결과입니다. 다시 조회해 주세요.";

function clock(timezone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const wall = (instant) => {
    const p = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
  };
  // Match core's offset sampling, including zones with half-hour DST transitions.
  const resolve = (value, fold = "") => {
    const local = value.length === 16 ? value + ":00" : value;
    const base = Date.parse(local + "Z");
    if (!Number.isFinite(base)) return NaN;
    const offsets = new Set([-48, -24, -6, 0, 6, 24, 48].map((hour) => {
      const sample = base + hour * 3600000;
      return Date.parse(wall(sample) + "Z") - sample;
    }));
    const choices = Array.from(offsets, (offset) => base - offset)
      .filter((instant) => wall(instant) === local).sort((a, b) => a - b);
    if (choices.length === 1 && !fold) return choices[0];
    if (choices.length === 2 && fold === "earlier") return choices[0];
    if (choices.length === 2 && fold === "later") return choices[1];
    return NaN;
  };
  return { wall, resolve };
}

// The same wall time can be both endpoints of a valid hour during a fall-back.
export function orderedFoldTimes(values) {
  try {
    const { resolve } = clock(values.timezone);
    return resolve(values.start_at, values.start_fold) < resolve(values.end_at, values.end_fold);
  } catch { return false; }
}

const defaultHours = { start_time: "09:00", end_time: "18:00", duration_minutes: 60 };
const allDays = [1, 2, 3, 4, 5, 6, 7];
const dayNames = ["월", "화", "수", "목", "금", "토", "일"];
const minutes = (text) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));

function validWeekdays(days) {
  return Array.isArray(days) && days.length >= 1 && days.length <= 7
    && days.every((day) => allDays.includes(day)) && new Set(days).size === days.length;
}

function describeWeekdays(days) {
  if (days.length === 7) return "매일";
  if (days.join() === "1,2,3,4,5") return "평일";
  if (days.join() === "6,7") return "주말";
  return days.map((day) => dayNames[day - 1]).join("·");
}

export function validHours(value) {
  const time = (text) => typeof text === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text);
  return time(value?.start_time) && time(value.end_time) && Number.isInteger(value.duration_minutes)
    && (value.buffer_minutes === undefined || (Number.isInteger(value.buffer_minutes) && value.buffer_minutes >= 0 && value.buffer_minutes <= 120))
    && value.duration_minutes >= 1 && value.duration_minutes <= Math.min(720, minutes(value.end_time) - minutes(value.start_time));
}

export function initialWindow(timezone, now = Date.now(), preferences = defaultHours) {
  const { start_time, end_time, duration_minutes } = validHours(preferences) ? preferences : defaultHours;
  const local = clock(timezone).wall(now);
  const day = Date.parse(local.slice(0, 10) + "T00:00Z");
  const next = Math.ceil((Date.parse(local + "Z") - day + 1000) / (15 * minute)) * 15;
  const weekdays = validWeekdays(preferences?.weekdays) ? preferences.weekdays : allDays;
  let offset = next + duration_minutes > minutes(end_time) ? 1 : 0;
  // Work with date labels, not 24-hour increments on local midnight through DST.
  while (!weekdays.includes(new Date(day + offset * 86400000).getUTCDay() || 7)) offset++;
  const start = offset > 0 ? minutes(start_time) : Math.max(minutes(start_time), next);
  return {
    date: new Date(day + offset * 86400000).toISOString().slice(0, 10),
    timezone, start_time: new Date(start * minute).toISOString().slice(11, 16),
    end_time, duration_minutes,
  };
}

function utc(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return NaN;
  const instant = Date.parse(value);
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 19) === value.slice(0, 19) ? instant : NaN;
}

export function checkedSlots(payload, query) {
  const reject = () => { throw new Error(invalidResult, { cause: "invalid_slots" }); };
  if (!Array.isArray(payload?.slots) || payload.slots.length > 1001 ||
      Object.entries(query).some(([key, value]) => payload[key] !== value)) reject();
  const { resolve, wall } = clock(query.timezone);
  const from = resolve(query.date + "T" + query.start_time);
  const to = resolve(query.date + "T" + query.end_time);
  if (!(from < to)) reject();
  let previousEnd = from;
  return payload.slots.map((slot) => {
    const start = utc(slot?.start_at);
    const end = utc(slot?.end_at);
    const until = utc(slot?.available_until);
    if (!(start >= previousEnd && end <= until && until <= to) || end - start !== query.duration_minutes * minute) reject();
    previousEnd = until;
    const draft = { timezone: query.timezone };
    for (const [name, instant] of [["start", start], ["end", end]]) {
      const local = wall(instant).slice(0, 16);
      const fold = slot[name + "_fold"];
      if (local.slice(0, 10) !== query.date || ![undefined, "earlier", "later"].includes(fold) || resolve(local, fold) !== instant) reject();
      draft[name + "_at"] = local;
      if (fold) draft[name + "_fold"] = fold;
    }
    return { draft, until: wall(until).slice(11, 16), remaining: Math.floor((until - end) / minute) };
  });
}

// Calendar arithmetic on date labels keeps seven local dates across DST and year boundaries.
function weekDates(start, weekdays) {
  const first = Date.parse(start + "T00:00:00Z");
  if (!Number.isFinite(first) || new Date(first).toISOString().slice(0, 10) !== start) return [];
  return Array.from({ length: 7 }, (_, i) => new Date(first + i * 86400000))
    .filter((date) => weekdays.includes(date.getUTCDay() || 7))
    .map((date) => date.toISOString().slice(0, 10));
}

export function checkedWeekSlots(payload, query) {
  const reject = () => { throw new Error(invalidResult, { cause: "invalid_slots" }); };
  const { weekdays, ...filters } = query;
  if (!validWeekdays(weekdays) || weekdays.some((day, i) => i && day <= weekdays[i - 1])
      || !validWeekdays(payload?.weekdays) || payload.weekdays.join() !== weekdays.join()
      || !Array.isArray(payload.days) || payload.days.length !== weekdays.length
      || payload.moving_id !== undefined || payload.moving_revision !== undefined || payload.slots !== undefined
      || Object.entries(filters).some(([key, value]) => payload[key] !== value)
      || (payload.buffer_minutes === undefined ? 0 : payload.buffer_minutes) !== (filters.buffer_minutes ?? 0)) reject();
  const dates = weekDates(filters.date, weekdays);
  if (dates.length !== weekdays.length) reject();
  return dates.map((date, index) => {
    const day = payload.days[index];
    if (day?.date !== date || !Array.isArray(day.slots)) reject();
    if (day.error !== undefined) {
      if (day.slots.length || !["nonexistent_local_time", "ambiguous_local_time"].includes(day.error)) reject();
      return { date, slots: [], error: day.error };
    }
    const daily = { ...filters, date };
    return { date, slots: checkedSlots({ ...daily, slots: day.slots }, daily) };
  });
}

export function failureMessage(error) {
  if (error.cause === "invalid_slots") return invalidResult;
  if (error.code === "availability_limit_exceeded") return "확정 일정이 1,000건을 넘습니다. 조회 범위를 줄여 주세요.";
  if (error.code === "nonexistent_local_time") return "시간대 변경으로 존재하지 않는 시각입니다. 다른 시작·종료 시각을 선택하세요.";
  if (error.code === "ambiguous_local_time") return "시간대 변경으로 두 번 나타나는 시각입니다. 중복 구간 밖으로 조회 범위를 넓혀 주세요.";
  if (error.status === 400) return "날짜·시간대·조회 범위와 필요한 시간을 확인하세요.";
  if (error.status === 401) return "로그인이 만료되었습니다. 다시 로그인하세요.";
  return "빈 시간을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

function timeLabel(value, fold) {
  return value.slice(11, 16) + (fold ? (fold === "earlier" ? " (첫 번째)" : " (두 번째)") : "");
}

function slotRow({ draft, until, remaining }, choose, label = "") {
  const row = document.createElement("li");
  const time = timeLabel(draft.start_at, draft.start_fold) + " – " + timeLabel(draft.end_at, draft.end_fold);
  row.innerHTML = '<div><strong></strong><small></small></div><button class="btn btn-secondary" type="button">이 시간 선택</button>';
  row.querySelector("strong").textContent = time;
  row.querySelector("small").textContent = remaining ? `${until}까지 비어 있음 · 종료 후 ${remaining}분 여유` : "이 구간에 딱 맞아요";
  const button = row.querySelector("button");
  button.setAttribute("aria-label", "이 시간 선택 · " + label + time + " 일정 초안 만들기");
  button.addEventListener("click", () => choose(draft));
  return row;
}

function renderWeek(container, days, choose) {
  let expanded = false;
  for (const { date, slots, error } of days) {
    const weekday = new Date(date + "T00:00:00Z").getUTCDay() || 7;
    const label = date + " (" + dayNames[weekday - 1] + ")";
    const section = document.createElement("details");
    section.className = "availability-day";
    section.innerHTML = "<summary><strong></strong><span></span></summary>";
    section.querySelector("strong").textContent = label;
    section.querySelector("span").textContent = error ? "시각 확인 필요" : slots.length ? slots.length + "개 추천" : "빈 시간 없음";
    if (slots.length) {
      const list = document.createElement("ul");
      list.setAttribute("aria-label", label + " 추천 시간");
      for (const slot of slots) list.append(slotRow(slot, choose, label + " "));
      section.append(list);
      section.open = !expanded;
      expanded = true;
    } else {
      const note = document.createElement("p");
      note.textContent = error ? failureMessage({ code: error }) : "필요한 시간과 일정 간격을 만족하는 구간이 없습니다.";
      section.append(note);
    }
    container.append(section);
  }
}

export function availabilityPanel({ timezone, zones, schedules, auth, isCurrent, choose }) {
  const panel = document.createElement("details");
  panel.className = "card availability";
  panel.innerHTML = `
    <summary>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M10 6v4l3 2m2 3 6 6"/></svg>
      <strong>빈 시간 찾기</strong><span>원하는 길이만큼 비어 있는 시간을 찾아보세요</span>
    </summary>
    <fieldset class="availability-mode">
      <legend>조회 기간</legend>
      <label><input type="radio" name="availability_period" value="day" checked>하루</label>
      <label><input type="radio" name="availability_period" value="week">7일</label>
    </fieldset>
    <div class="availability-week-filter" hidden>
      <p>시작일부터 7일 중 선택한 요일만 조회합니다. 요일을 저장하려면 ‘내 기본 시간’에서 ‘현재 값 저장’을 누르세요.</p>
    </div>
    <form data-availability aria-label="빈 시간 찾기">
      <label class="field"><span data-date-label>날짜</span><input class="input" type="date" name="date" min="1000-01-01" max="9999-12-31" required></label>
      <label class="field">시간대 (IANA)<input class="input" name="timezone" list="availability-zones" maxlength="64" required></label>
      <datalist id="availability-zones"></datalist>
      <label class="field">조회 시작<input class="input" type="time" name="start_time" required></label>
      <label class="field">조회 종료<input class="input" type="time" name="end_time" required></label>
      <label class="field">필요한 시간 (분)<input class="input" type="number" name="duration_minutes" min="1" max="720" required></label>
      <label class="field">일정 간격 (분)<input class="input" type="number" name="buffer_minutes" value="0" min="0" max="120" required aria-describedby="availability-gap"></label>
      <button type="submit" class="btn btn-primary">조회하기</button>
    </form>
    <p class="muted" id="availability-gap">다른 시간 지정 일정 앞뒤로 비워 둘 시간입니다. 0~120분까지 정할 수 있습니다.</p>
    <div class="planning-defaults">
      <button type="button" data-plan-toggle aria-expanded="false" aria-controls="planning-actions">내 기본 시간</button>
      <span data-plan-summary></span>
      <div id="planning-actions" hidden>
        <p>조회 시작·종료, 필요한 시간, 일정 간격과 선호 요일을 계정에 저장합니다. 직접 선택한 날짜와 시간대는 유지합니다.</p>
        <fieldset class="planning-weekdays">
          <legend>처음 제안할 요일</legend>
          <div class="planning-days"></div>
          <div class="planning-shortcuts">
            <button type="button" data-days="1,2,3,4,5">평일</button>
            <button type="button" data-days="6,7">주말</button>
            <button type="button" data-days="1,2,3,4,5,6,7">매일</button>
          </div>
        </fieldset>
        <div class="planning-buttons">
          <button type="button" class="btn btn-secondary" data-plan-apply>기본 시간 적용</button>
          <button type="button" class="btn btn-secondary" data-plan-save>현재 값 저장</button>
          <button type="button" class="btn btn-secondary" data-plan-reset>초기화</button>
        </div>
      </div>
      <p data-plan-feedback aria-live="polite"></p>
    </div>
    <p class="muted">확정 일정만 반영합니다. 종일 일정은 하루 전체를, 종료 시각이 없는 일정은 30분을 사용합니다.</p>
    <p role="status" aria-live="polite"></p>
    <ul aria-label="추천 시간"></ul>
    <div class="availability-week"></div>`;
  const form = panel.querySelector("form");
  const button = form.querySelector("button");
  const message = panel.querySelector("[role=status]");
  const list = panel.querySelector("ul");
  const weekly = panel.querySelector('[value="week"]');
  const weekFilter = panel.querySelector(".availability-week-filter");
  const weekList = panel.querySelector(".availability-week");
  for (const zone of zones) panel.querySelector("datalist").append(new Option(zone, zone));
  for (const [name, value] of Object.entries(initialWindow(timezone))) form.elements[name].value = value;

  let pending;
  const reset = () => {
    pending?.abort();
    pending = null;
    list.replaceChildren();
    weekList.replaceChildren();
    message.textContent = "";
    message.className = "";
    button.disabled = false;
    button.textContent = "조회하기";
    list.removeAttribute("aria-busy");
    for (const input of form.querySelectorAll("input")) input.setCustomValidity("");
  };
  const toggle = panel.querySelector("[data-plan-toggle]");
  const actions = panel.querySelector("#planning-actions");
  const summary = panel.querySelector("[data-plan-summary]");
  const feedback = panel.querySelector("[data-plan-feedback]");
  const apply = panel.querySelector("[data-plan-apply]");
  const save = panel.querySelector("[data-plan-save]");
  const restore = panel.querySelector("[data-plan-reset]");
  const weekdayInputs = actions.querySelector(".planning-weekdays");
  let singleStart;
  const switchPeriod = () => {
    reset();
    // A rounded start for today would hide mornings on every later date.
    if (!touched && weekly.checked) {
      singleStart = form.elements.start_time.value;
      form.elements.start_time.value = preferences?.start_time ?? defaultHours.start_time;
    } else if (!touched && singleStart) {
      form.elements.start_time.value = singleStart;
      singleStart = null;
    }
    weekFilter.hidden = !weekly.checked;
    form.querySelector("[data-date-label]").textContent = weekly.checked ? "시작일" : "날짜";
    form.elements.date.max = weekly.checked ? "9999-12-25" : "9999-12-31";
    weekdayInputs.querySelector("legend").textContent = weekly.checked ? "조회할 요일" : "처음 제안할 요일";
    if (weekly.checked) weekFilter.prepend(weekdayInputs);
    else actions.querySelector(".planning-buttons").before(weekdayInputs);
    feedback.textContent = "";
  };
  panel.querySelector(".availability-mode").addEventListener("change", switchPeriod);
  const selectedDays = () => allDays.filter((day) => dayButtons[day - 1].getAttribute("aria-pressed") === "true");
  const daysChanged = () => {
    if (weekly.checked) reset();
    feedback.textContent = weekly.checked ? "" : "현재 값 저장을 누르면 선택한 요일을 적용합니다.";
  };
  const dayButtons = allDays.map((day) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = dayNames[day - 1];
    button.setAttribute("aria-label", dayNames[day - 1] + "요일");
    button.setAttribute("aria-pressed", "true");
    button.addEventListener("click", () => {
      button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
      daysChanged();
    });
    weekdayInputs.querySelector(".planning-days").append(button);
    return button;
  });
  const selectDays = (days) => dayButtons.forEach((button, i) => button.setAttribute("aria-pressed", String(days.includes(i + 1))));
  for (const button of weekdayInputs.querySelectorAll("[data-days]")) button.addEventListener("click", () => {
    selectDays(button.dataset.days.split(",").map(Number));
    daysChanged();
  });
  let preferences;
  let reviewLatest = false;
  let versioned = false;
  let defaultRequest = false;
  let touched = false;
  let dateSelected = false;
  const applyHours = (value) => {
    reset();
    for (const field of Object.keys(defaultHours)) form.elements[field].value = value[field];
    form.elements.buffer_minutes.value = value.buffer_minutes ?? 0;
  };
  const updatePreferences = async (action) => {
    if (defaultRequest || !panel.isConnected || !isCurrent()) return;
    if (action !== "load" && !preferences) return;
    const fields = Object.fromEntries(new FormData(form));
    fields.duration_minutes = Number(fields.duration_minutes);
    fields.buffer_minutes = form.elements.buffer_minutes.valueAsNumber;
    fields.weekdays = selectedDays();
    if (action === "save" && !form.elements.buffer_minutes.checkValidity()) {
      feedback.textContent = "일정 간격은 0분부터 120분 사이의 정수로 입력하세요.";
      form.elements.buffer_minutes.focus();
      return;
    }
    if (action === "save" && !fields.weekdays.length) {
      feedback.textContent = "요일을 하나 이상 선택하세요.";
      dayButtons[0].focus();
      return;
    }
    if (action === "save" && !validHours(fields)) {
      feedback.textContent = "조회 구간 안에 필요한 시간(1~720분)이 들어가도록 입력하세요.";
      return;
    }
    if (action === "reset" && !confirm("다른 기기에도 적용되는 기본 시간을 매일 09:00~18:00, 60분, 간격 0분으로 초기화할까요?")) return;
    defaultRequest = true;
    apply.disabled = save.disabled = restore.disabled = weekdayInputs.disabled = true;
    feedback.textContent = action === "load" ? "기본 시간을 불러오는 중…" : "기본 시간을 저장하는 중…";
    try {
      const value = await (action === "load" ? auth.getPlanningDefaults()
        : action === "save" ? auth.savePlanningDefaults(fields, preferences.version) : auth.resetPlanningDefaults(preferences.version));
      if (!isCurrent() || !panel.isConnected) return;
      if (!validHours(value) || !value.timezone || typeof value.timezone !== "string") throw new Error("invalid_defaults");
      if ((versioned || value.version !== undefined)
          && (typeof value.version !== "string" || !/^[a-f0-9]{64}$/.test(value.version))) throw new Error("invalid_version");
      versioned ||= Boolean(value.version);
      const days = value.weekdays === undefined ? allDays : value.weekdays;
      if (!validWeekdays(days)) throw new Error("invalid_weekdays");
      clock(value.timezone);
      const expected = action === "reset" ? defaultHours : fields;
      if (action !== "load" && (Object.keys(defaultHours).some((key) => value[key] !== expected[key])
          || (value.buffer_minutes ?? 0) !== (expected.buffer_minutes ?? 0)
          || days.join() !== (expected.weekdays || allDays).join())) throw new Error("unexpected_defaults");
      preferences = { ...value, weekdays: days };
      if (!reviewLatest) {
        if (weekly.checked && days.join() !== selectedDays().join()) reset();
        selectDays(days);
      }
      summary.textContent = `${describeWeekdays(days)} · ${value.start_time} – ${value.end_time} · ${value.duration_minutes}분`;
      if (value.buffer_minutes) summary.textContent += ` · 간격 ${value.buffer_minutes}분`;
      if (action === "load" && !reviewLatest && !touched && !pending && panel.open) {
        // An explicit date from the dashboard must not advance to tomorrow.
        if (dateSelected) applyHours(value);
        else {
          const defaults = initialWindow(timezone, Date.now(), value);
          form.elements.date.value = defaults.date;
          if (weekly.checked) {
            singleStart = defaults.start_time;
            defaults.start_time = value.start_time;
          }
          applyHours({ ...defaults, buffer_minutes: value.buffer_minutes });
        }
      }
      feedback.textContent = reviewLatest ? "최신 계정 값을 불러왔습니다. 입력한 조건은 유지했습니다. 요약을 확인한 뒤 적용하거나 저장하세요."
        : action === "load" ? "" : action === "reset"
        ? "계정 기본 시간을 초기화했습니다. 현재 조회 조건은 유지됩니다." : "기본 시간을 계정에 저장했습니다.";
      reviewLatest = false;
    } catch (error) {
      if (!isCurrent() || !panel.isConnected) return;
      if (action !== "load") reviewLatest = true;
      feedback.textContent = error.status === 412 ? "다른 곳에서 기본 시간이 변경됐습니다. 저장하지 않았습니다. 다시 불러오기로 최신 값을 확인하세요."
        : action === "load" ? "기본 시간을 불러오지 못했습니다. 직접 입력해서 조회할 수 있습니다."
        : "기본 시간의 저장 결과를 확인하지 못했습니다. 다시 불러와 확인하세요.";
      preferences = null;
      summary.textContent = "";
    } finally {
      defaultRequest = false;
      apply.textContent = preferences ? "기본 시간 적용" : "다시 불러오기";
      apply.disabled = weekdayInputs.disabled = false;
      save.disabled = restore.disabled = !preferences;
    }
  };
  toggle.addEventListener("click", () => {
    actions.hidden = !actions.hidden;
    toggle.setAttribute("aria-expanded", String(!actions.hidden));
  });
  apply.addEventListener("click", () => {
    if (!preferences) return void updatePreferences("load");
    touched = true;
    applyHours(preferences);
    selectDays(preferences.weekdays);
    feedback.textContent = "선택한 날짜와 시간대에 기본 시간을 적용했습니다.";
  });
  save.addEventListener("click", () => void updatePreferences("save"));
  restore.addEventListener("click", () => void updatePreferences("reset"));
  form.addEventListener("input", () => {
    touched = true;
    reset();
    if (preferences) feedback.textContent = "";
  });
  panel.addEventListener("toggle", () => {
    if (!panel.open) reset();
    else if (!preferences) void updatePreferences("load");
  });
  const openDate = (date, zone) => {
    if (!isCurrent()) return;
    panel.querySelector('[value="day"]').checked = true;
    switchPeriod();
    dateSelected = true;
    form.elements.date.value = date;
    form.elements.timezone.value = zone;
    if (!touched) applyHours(preferences || defaultHours);
    panel.open = true;
    panel.scrollIntoView({ block: "start" });
    form.elements.date.focus({ preventScroll: true });
  };
  const invalid = (name, reason) => {
    form.elements[name].setCustomValidity(reason);
    form.elements[name].reportValidity();
  };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending || !isCurrent()) return;
    touched = true;
    reset();
    const query = Object.fromEntries(new FormData(form));
    query.duration_minutes = Number(query.duration_minutes);
    if (form.elements.buffer_minutes.valueAsNumber === 0) delete query.buffer_minutes;
    else query.buffer_minutes = form.elements.buffer_minutes.valueAsNumber;
    query.timezone = query.timezone.trim();
    if (!query.timezone || /^[+-]/.test(query.timezone)) return invalid("timezone", "도시의 시간대를 선택하세요.");
    try { clock(query.timezone); }
    catch { return invalid("timezone", "Asia/Seoul처럼 올바른 IANA 시간대를 입력하세요."); }
    if (query.start_time >= query.end_time) return invalid("end_time", "종료 시각은 같은 날의 시작 시각보다 늦어야 합니다.");
    if (weekly.checked) {
      if (weekdayInputs.disabled) {
        message.textContent = "기본 시간과 요일을 확인한 뒤 다시 조회하세요.";
        return;
      }
      query.weekdays = selectedDays();
      if (!query.weekdays.length) {
        message.textContent = "조회할 요일을 하나 이상 선택하세요.";
        dayButtons[0].focus();
        return;
      }
    }
    const controller = new AbortController();
    pending = controller;
    const current = () => isCurrent() && pending === controller && panel.isConnected && panel.open;
    button.disabled = true;
    button.textContent = "조회 중…";
    list.setAttribute("aria-busy", "true");
    message.textContent = "빈 시간을 찾고 있습니다.";
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
      const payload = await schedules.availability(query, signal);
      if (!current()) return;
      const select = (draft) => {
        if (panel.open && panel.isConnected && isCurrent()) choose(draft);
      };
      if (query.weekdays) {
        const days = checkedWeekSlots(payload, query);
        const total = days.reduce((sum, day) => sum + day.slots.length, 0);
        const dates = weekDates(query.date, allDays);
        const skipped = days.filter((day) => day.error).length;
        message.textContent = `${query.date} – ${dates[6]} · ${describeWeekdays(query.weekdays)}\n` +
          `${query.timezone} · ${query.duration_minutes}분 일정 · 간격 ${query.buffer_minutes || 0}분 · 추천 ${total}개` +
          (skipped ? ` · 시각 확인 필요 ${skipped}일` : "") +
          (total ? "\n시간을 선택하면 일정 초안이 열립니다." : "\n추천할 시간이 없습니다. 조회 조건을 바꿔 보세요.");
        renderWeek(weekList, days, select);
        return;
      }
      const slots = checkedSlots(payload, query);
      message.textContent = slots.length
        ? `${query.date} · ${query.timezone} · ${query.duration_minutes}분 일정 ${slots.length}개 추천${query.buffer_minutes ? " · 간격 " + query.buffer_minutes + "분" : ""}\n구간별 첫 시작 시각입니다. 선택하면 일정 초안이 열립니다.`
        : "조건에 맞는 빈 시간이 없습니다. 조회 범위를 넓히거나 필요한 시간을 줄여 보세요.";
      for (const slot of slots) list.append(slotRow(slot, select));
    } catch (error) {
      if (!current()) return;
      message.textContent = failureMessage(error);
      message.className = "alert error";
      button.textContent = "다시 시도";
    } finally {
      if (pending === controller) {
        pending = null;
        button.disabled = false;
        if (button.textContent !== "다시 시도") button.textContent = "다시 조회";
        list.removeAttribute("aria-busy");
      }
    }
  });
  return { panel, reset, timezone, openDate };
}
