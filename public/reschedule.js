import { checkedSlots, validHours, failureMessage } from "./availability.js?v=dev";

export function movingSchedule(item) {
  if (item?.status !== "confirmed" || item.all_day || !Number.isSafeInteger(item.revision) || item.revision < 1 ||
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.id)) return null;
  const start = Date.parse(item.start_at);
  const duration = item.end_at == null ? 30 : (Date.parse(item.end_at) - start) / 60000;
  if (!Number.isFinite(start) || !Number.isInteger(duration) || duration < 1 || duration > 720) return null;
  const timezone = item.timezone || "UTC";
  try { new Intl.DateTimeFormat("ko-KR", { timeZone: timezone }); }
  catch { return null; }
  return { moving_id: item.id.toLowerCase(), moving_revision: item.revision, timezone, duration_minutes: duration };
}

export function moveOptions(payload, query, original) {
  // Verify every echoed filter, including the moving schedule and revision, before using any UTC value.
  checkedSlots(payload, query);
  return payload.slots.filter((slot) => Date.parse(slot.start_at) !== Date.parse(original));
}

function savedMove(result, item, slot) {
  return result?.id === item.id && result.revision === item.revision + 1 &&
    typeof result.title === "string" && (result.reminders == null || Array.isArray(result.reminders)) &&
    result.status === "confirmed" && !result.all_day && (result.timezone || "UTC") === (item.timezone || "UTC") &&
    Date.parse(result.start_at) === Date.parse(slot.start_at) &&
    (item.end_at == null ? result.end_at == null : Date.parse(result.end_at) === Date.parse(slot.end_at));
}

function localDate(instant, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(instant);
  const p = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return [p.year, p.month, p.day].join("-");
}

export function reschedulePanel({ item, schedules, auth, operations, isCurrent, refreshDetail, inaccessible, lock, busy }) {
  const fixed = movingSchedule(item);
  if (!fixed) return null;
  const { id, revision } = item;
  const { timezone, duration_minutes: duration } = fixed;
  const time = new Intl.DateTimeFormat("ko-KR", {
    timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "shortOffset",
  });
  const range = (start, end) => {
    const first = time.format(Date.parse(start));
    if (!end) return first + " · 종료 없음";
    const last = time.format(Date.parse(end));
    const zone = first.match(/GMT.*$/)?.[0];
    const sameZone = zone && last.endsWith(zone);
    const endDate = localDate(Date.parse(end), timezone);
    const prefix = endDate === localDate(Date.parse(start), timezone) ? "" : endDate + " ";
    return (sameZone ? first.slice(0, -zone.length).trim() : first) + " – " + prefix + last;
  };
  const describe = (entry) => {
    const start = localDate(Date.parse(entry.start_at), timezone);
    return start + " " + range(entry.start_at, item.end_at == null ? null : entry.end_at);
  };
  const panel = document.createElement("details");
  panel.className = "move-schedule";
  panel.innerHTML = `
    <summary>빈 시간으로 옮기기</summary>
    <p data-move-info></p>
    <form data-move-form>
      <label class="field">이동 날짜<input class="input" type="date" name="date" min="1000-01-01" max="9999-12-31" required></label>
      <label class="field">조회 시작<input class="input" type="time" name="start_time" value="09:00" required></label>
      <label class="field">조회 종료<input class="input" type="time" name="end_time" value="18:00" required></label>
      <label class="field">일정 간격 (분)<input class="input" type="number" name="buffer_minutes" value="0" min="0" max="120" required aria-describedby="move-gap"></label>
      <button type="submit" class="btn btn-secondary">빈 시간 조회</button>
    </form>
    <p class="muted" id="move-gap">다른 시간 지정 일정 앞뒤로 비워 둘 시간입니다. 0~120분까지 정할 수 있습니다.</p>
    <p role="status"></p>
    <div data-move-options></div>
    <div data-move-review hidden>
      <dl><dt>변경 전</dt><dd></dd><dt>변경 후</dt><dd></dd></dl>
      <p>옮기면 새 시작 시각에 맞춰 알림 시각을 다시 계산합니다.</p>
      <button type="button" class="btn btn-primary" data-move-confirm>이 시간으로 이동 확정</button>
      <button type="button" class="btn btn-secondary" data-move-cancel>다시 선택</button>
    </div>
    <button type="button" hidden class="btn btn-secondary" data-move-refresh>최신 일정 확인</button>`;
  const info = panel.querySelector("[data-move-info]");
  info.textContent = timezone + " · " + duration + "분" + (item.end_at == null ? " 자리 조회 · 종료 없음 유지" : " 유지") +
    (item.series_id || item.recurrence ? " · 이번 회차만 이동" : "");
  const form = panel.querySelector("form");
  const search = form.querySelector("button");
  const status = panel.querySelector("[role=status]");
  const choices = panel.querySelector("[data-move-options]");
  const review = panel.querySelector("[data-move-review]");
  const save = panel.querySelector("[data-move-confirm]");
  const cancel = panel.querySelector("[data-move-cancel]");
  const refresh = panel.querySelector("[data-move-refresh]");
  const current = () => panel.isConnected && isCurrent();
  form.elements.date.value = localDate(Math.max(Date.now(), Date.parse(item.start_at)), timezone);

  let touched = false;
  let loaded = false;
  let request;
  let selected;
  let writing = false;
  const clear = () => {
    request?.abort();
    request = null;
    selected = null;
    form.elements.end_time.setCustomValidity("");
    search.disabled = false;
    search.textContent = "빈 시간 조회";
    choices.replaceChildren();
    choices.hidden = false;
    review.hidden = refresh.hidden = true;
    status.textContent = "";
  };
  const requireRefresh = (message) => {
    clear();
    status.textContent = message;
    form.hidden = true;
    refresh.hidden = false;
  };
  const preview = (slot, uncertain = false) => {
    selected = slot;
    const [before, after] = review.querySelectorAll("dd");
    before.textContent = describe(item);
    after.textContent = describe(slot) + (slot.buffer_minutes ? " · 간격 " + slot.buffer_minutes + "분" : "");
    choices.hidden = true;
    review.hidden = false;
    form.hidden = cancel.hidden = uncertain;
    refresh.hidden = !uncertain;
    save.textContent = uncertain ? "같은 요청 다시 시도" : "이 시간으로 이동 확정";
    status.textContent = uncertain ? "이동 결과를 확인할 수 없습니다. 최신 일정을 확인하거나 같은 요청으로 다시 시도하세요." : "";
  };
  const failure = (error) => {
    if (error.status === 404 || error.status === 403) return inaccessible();
    if (error.status === 412) return requireRefresh("일정이 변경되었습니다. 최신 내용을 확인한 후 다시 조회하세요.");
    if (error.code === "move_not_supported") return requireRefresh("이 일정은 이동할 수 없습니다. 일정 상태와 시작 시각을 확인하세요.");
    if (error.code === "idempotency_conflict") return requireRefresh("이동 요청 정보가 일치하지 않습니다. 최신 일정을 확인하세요.");
    clear();
    if (error.code === "slot_unavailable") status.textContent = "선택한 시간에 다른 일정이 생겼습니다. 빈 시간을 다시 조회하세요.";
    else if (error.code === "move_unchanged") status.textContent = "원래 시각과 같습니다. 다른 시간을 선택하세요.";
    else status.textContent = failureMessage(error);
    search.textContent = "다시 조회";
  };
  panel.addEventListener("toggle", async () => {
    if (!panel.open) {
      if (request) clear();
      return;
    }
    if (loaded || !current()) return;
    loaded = true;
    const operation = operations.get(id);
    if (operation?.revision === revision) {
      preview(operation.slot, true);
      return;
    }
    operations.delete(id);
    try {
      const defaults = await auth.getPlanningDefaults();
      if (!current() || touched || !validHours(defaults)) return;
      form.elements.start_time.value = defaults.start_time;
      form.elements.end_time.value = defaults.end_time;
      form.elements.buffer_minutes.value = defaults.buffer_minutes ?? 0;
    } catch { /* Keep editable local hours when the account service is unavailable. */ }
  });
  form.addEventListener("input", () => {
    touched = true;
    clear();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!current() || request || writing || form.hidden) return;
    touched = true;
    clear();
    const query = { ...Object.fromEntries(new FormData(form)), ...fixed };
    if (form.elements.buffer_minutes.valueAsNumber === 0) delete query.buffer_minutes;
    else query.buffer_minutes = form.elements.buffer_minutes.valueAsNumber;
    if (query.start_time >= query.end_time) {
      form.elements.end_time.setCustomValidity("같은 날의 시작보다 늦은 시각을 입력하세요.");
      form.elements.end_time.reportValidity();
      return;
    }
    const controller = new AbortController();
    request = controller;
    search.disabled = true;
    status.textContent = "이 일정을 제외한 빈 시간을 찾고 있습니다.";
    try {
      const payload = await schedules.availability(query, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
      if (!current() || request !== controller) return;
      const slots = moveOptions(payload, query, item.start_at);
      status.textContent = slots.length ? "옮길 시간을 선택하세요." : "옮길 수 있는 다른 시간이 없습니다. 날짜나 조회 범위를 바꿔 보세요.";
      for (const slot of slots) {
        const option = document.createElement("button");
        option.type = "button";
        option.className = "btn btn-secondary";
        option.textContent = range(slot.start_at, slot.end_at);
        option.addEventListener("click", () => {
          preview({ ...slot, buffer_minutes: query.buffer_minutes ?? 0 });
          save.focus();
        });
        choices.append(option);
      }
    } catch (error) {
      if (current() && request === controller) failure(error);
    } finally {
      if (request === controller) {
        request = null;
        search.disabled = false;
      }
    }
  });
  cancel.addEventListener("click", () => {
    selected = null;
    review.hidden = true;
    choices.hidden = false;
    choices.querySelector("button")?.focus();
  });
  refresh.addEventListener("click", async () => {
    if (writing || !current()) return;
    refresh.disabled = save.disabled = true;
    try {
      const latest = await schedules.get(id);
      if (!current()) return;
      if (latest?.id !== id || !Number.isSafeInteger(latest.revision) || latest.revision < revision ||
          typeof latest.title !== "string" || !Number.isFinite(Date.parse(latest.start_at))) throw new Error("Invalid schedule");
      const operation = operations.get(id);
      if (latest.revision === revision && operation && Date.now() - operation.at < 86400000) {
        status.textContent = "변경이 확인되지 않았습니다. 같은 요청으로 다시 시도하세요.";
        return;
      }
      operations.delete(id);
      refreshDetail(latest, false);
    } catch (error) {
      if (!current()) return;
      if (error.status === 404 || error.status === 403) inaccessible();
      else status.textContent = "최신 일정을 확인할 수 없습니다. 잠시 후 다시 시도하세요.";
    } finally {
      refresh.disabled = save.disabled = false;
    }
  });
  save.addEventListener("click", async () => {
    if (writing || !current() || !selected || review.hidden) return;
    if (busy()) {
      status.textContent = "진행 중인 일정 작업이 끝나면 다시 확인하세요.";
      return;
    }
    const operation = operations.get(id) ?? { key: crypto.randomUUID(), revision, slot: selected, at: Date.now() };
    if (operation.revision !== revision || operation.slot.start_at !== selected.start_at ||
        operation.slot.buffer_minutes !== selected.buffer_minutes || Date.now() - operation.at >= 86400000) {
      return requireRefresh("이동 요청을 다시 사용할 수 없습니다. 최신 일정을 확인하세요.");
    }
    operations.set(id, operation);
    writing = true;
    lock(true);
    form.hidden = cancel.hidden = refresh.hidden = save.disabled = true;
    status.textContent = "일정을 옮기고 있습니다.";
    let updated;
    try {
      updated = await schedules.reschedule(id, operation.slot.start_at, revision, operation.key, operation.slot.buffer_minutes);
      if (!current()) return;
      if (!savedMove(updated, item, operation.slot)) throw new Error("Unconfirmed move");
      operations.delete(id);
    } catch (error) {
      if (!current()) return;
      if (!error.status || error.status >= 500 || error.status === 408) {
        preview(operation.slot, true);
      } else {
        operations.delete(id);
        form.hidden = false;
        failure(error);
      }
      return;
    } finally {
      writing = false;
      lock(false);
      save.disabled = false;
    }
    refreshDetail(updated, true);
  });
  return panel;
}
