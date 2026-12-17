const uuid = (value) => typeof value === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
const date = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
const instant = (value) => typeof value === "string" && date(value.slice(0, 10)) &&
  /^T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?Z$/.test(value.slice(10)) && Number.isFinite(Date.parse(value));
const statuses = new Map([["confirmed", "확정"], ["tentative", "미정"], ["cancelled", "취소"]]);

function issueText(issue) {
  const [code, name] = issue.split(":");
  if (code === "missing_or_duplicate_summary") return "제목이 없거나 여러 개입니다.";
  if (code === "missing_or_duplicate_dtstart") return "시작일이 없거나 여러 개입니다.";
  if (code === "invalid_summary_length") return "제목 길이를 확인하세요.";
  if (code === "unsupported_status") return "지원하지 않는 일정 상태입니다.";
  if (code === "unsupported_property" && name === "rrule") return "반복 규칙이 있는 일정은 가져올 수 없습니다.";
  if (/^invalid_(dtstart|dtend|all_day_range|time_range)$/.test(code)) return "시작과 종료 날짜 또는 시각을 확인하세요.";
  if (code.startsWith("missing")) return "필수 정보가 빠졌습니다.";
  if (code.startsWith("duplicate")) return "같은 속성이 여러 번 지정됐습니다.";
  if (code.startsWith("malformed")) return "속성 형식이 올바르지 않습니다.";
  if (/^(unknown|unsupported)/.test(code)) return "지원하지 않는 속성이 있습니다.";
  return "파일에서 이 일정의 정보를 확인하세요.";
}

function when(item) {
  if (item.all_day) {
    if (!date(item.start_date) || !date(item.end_date) || item.end_date <= item.start_date) return "";
    // DTEND is exclusive. Never convert a calendar date via the browser's timezone.
    const last = new Date(Date.parse(item.end_date) - 86400000).toISOString().slice(0, 10);
    return "종일 · " + item.start_date + (last === item.start_date ? "" : " ~ " + last);
  }
  if (!instant(item.start_at) || typeof item.timezone !== "string") return "";
  try {
    return new Date(item.start_at).toLocaleString("ko-KR", {
      timeZone: item.timezone, dateStyle: "medium", timeStyle: "short",
    }) + " · " + item.timezone;
  } catch { return ""; }
}

export function readPreview(data) {
  if (!uuid(data?.preview_id) || !instant(data.expires_at) || typeof data.duplicate_file !== "boolean" ||
      !Array.isArray(data.events) || data.events.length > 100) throw new Error("Invalid preview");
  const seen = new Set();
  const rows = data.events.map((item) => {
    if (!uuid(item?.item_id) || seen.has(item.item_id.toLowerCase()) || typeof item.title !== "string" ||
        !(item.issues === null || (Array.isArray(item.issues) && item.issues.every(v => typeof v === "string"))) ||
        !(typeof item.possible_duplicates === "boolean" || Array.isArray(item.possible_duplicates))) {
      throw new Error("Invalid preview item");
    }
    seen.add(item.item_id.toLowerCase());
    const duplicate = Array.isArray(item.possible_duplicates) ? item.possible_duplicates.length > 0 : item.possible_duplicates;
    const problems = new Set((item.issues || []).map(issueText));
    const timing = item.issues?.some(issue => /^(missing_or_duplicate_dtstart|invalid_dtstart)/.test(issue)) ? "" : when(item);
    const status = statuses.get(item.status);
    if (!problems.size && (!timing || !item.title.trim() || !status || typeof item.all_day !== "boolean")) {
      problems.add("제목, 날짜 또는 상태를 확인할 수 없습니다.");
    }
    return { id: item.item_id, title: item.title || "제목 없음", timing, status, duplicate,
      problem: [...problems].join(" "), checked: !duplicate && !problems.size };
  });
  return { id: data.preview_id, repeated: data.duplicate_file, rows, keys: new Map() };
}

export function selection(preview) {
  return preview.rows.filter(row => row.checked && !row.problem).map(row => row.id).sort();
}

export function importPanel({ schedules, auth, active, failure, refresh }) {
  const host = document.createElement("div");
  let input, preview, pending, saving = false, uncertain = false;
  const current = version => active(panel) && version === auth.sessionVersion;
  const panel = {
    mount(file) {
      if (!file) return;
      file.closest(".calendar-files").after(host);
      // A pending list request can re-render the form while the file picker
      // is open. Keep the original input and its pending change event.
      if (input) {
        file.replaceWith(input);
      } else {
        input = file;
        input.addEventListener("change", upload);
      }
      input.disabled = saving || uncertain;
    },
  };

  function reset() {
    pending = preview = null;
    saving = uncertain = input.disabled = false;
    host.replaceChildren();
  }

  function message(text, error = false) {
    const p = document.createElement("p");
    p.className = error ? "alert error" : "alert info";
    p.setAttribute("role", error ? "alert" : "status");
    p.textContent = text;
    return p;
  }

  async function upload(event) {
    const file = input.files[0];
    if (!file || saving || uncertain || event.currentTarget !== input || !active(panel)) return;
    input.value = "";
    reset();
    if (file.size > 1024 * 1024) {
      host.append(message("iCalendar 파일은 1 MiB 이하여야 합니다.", true));
      return;
    }
    const version = auth.sessionVersion;
    const request = pending = schedules.importPreview(file);
    host.append(message("미리보기를 준비하고 있습니다."));
    try {
      const data = await request;
      if (!current(version) || pending !== request) return;
      preview = readPreview(data);
      draw(file.name);
    } catch (error) {
      if (current(version) && pending === request) {
        host.replaceChildren(message(failure(error, "iCalendar 미리보기를 불러오지 못했습니다."), true));
      }
    } finally {
      if (pending === request) pending = null;
    }
  }

  function draw(name) {
    const { rows, repeated } = preview;
    host.innerHTML = `<fieldset class="ics-preview">
      <legend>가져올 일정 미리보기</legend>
      <bdi data-ics-name></bdi>
      ${repeated ? "<p>이전에 읽은 파일입니다. 가져올 일정을 다시 확인하세요.</p>" : ""}
      ${rows.some(row => row.duplicate && !row.problem) ? "<p>중복 의심 항목은 기본 선택에서 제외했습니다. 선택하면 새 일정으로 추가됩니다.</p>" : ""}
      <div class="ics-actions">
        <button class="btn btn-secondary" type="button" data-ics-exclude>중복 의심 제외</button>
        <button class="btn btn-secondary" type="button" data-ics-all>선택 가능 항목 전체</button>
        <button class="btn btn-secondary" type="button" data-ics-none>선택 해제</button>
      </div>
      <div class="ics-list"></div>
      <p role="status" data-ics-count></p>
      <div data-ics-error></div>
      <div class="ics-actions">
        <button class="btn btn-primary" type="button" data-ics-confirm>선택 항목 가져오기</button>
        <button class="btn btn-secondary" type="button" data-ics-close>미리보기 닫기</button>
      </div>
    </fieldset>`;
    const find = selector => host.querySelector(selector);
    find("[data-ics-name]").textContent = name;
    const list = find(".ics-list");
    const errorBox = find("[data-ics-error]");
    const confirm = find("[data-ics-confirm]");
    const close = find("[data-ics-close]");
    const exclude = find("[data-ics-exclude]");
    const all = find("[data-ics-all]");
    const none = find("[data-ics-none]");
    const boxes = rows.map(row => {
      const label = document.createElement("label");
      label.innerHTML = `<input type="checkbox"><span><strong dir="auto"></strong> <small></small><span></span><em></em></span>`;
      const box = label.querySelector("input");
      box.dataset.icsItem = row.id;
      label.querySelector("strong").textContent = row.title;
      label.querySelector("small").textContent = row.status || "";
      label.querySelector("span span").textContent = row.timing;
      label.querySelector("em").textContent = [row.duplicate && "중복 의심", row.problem && "선택 불가 · " + row.problem].filter(Boolean).join(" · ");
      box.onchange = () => {
        if (!saving && !uncertain && !row.problem) row.checked = box.checked;
        update();
      };
      list.append(label);
      return box;
    });
    const blocked = rows.filter(row => row.problem).length;
    function update() {
      const count = selection(preview).length;
      const locked = saving || uncertain;
      boxes.forEach((box, i) => {
        box.checked = rows[i].checked;
        box.disabled = locked || Boolean(rows[i].problem);
      });
      find("[data-ics-count]").textContent = rows.length ?
        `전체 ${rows.length}건 · 선택 ${count}건 · 선택 불가 ${blocked}건` : "가져올 일정이 없습니다.";
      input.disabled = locked;
      all.disabled = exclude.disabled = locked || blocked === rows.length;
      none.disabled = locked || !count;
      confirm.disabled = saving || !count;
      confirm.textContent = saving ? "가져오는 중…" : uncertain ? "같은 선택으로 다시 시도" : "선택 항목 가져오기";
      close.disabled = saving;
    }
    function setChecked(predicate) {
      for (const row of rows) row.checked = !row.problem && predicate(row);
      update();
    }
    exclude.onclick = () => setChecked(row => row.checked && !row.duplicate);
    all.onclick = () => setChecked(() => true);
    none.onclick = () => setChecked(() => false);
    close.onclick = () => { reset(); input.focus(); };
    confirm.onclick = async () => {
      if (!preview || saving || !active(panel) || !confirm.isConnected) return;
      const ids = selection(preview);
      if (!ids.length) return;
      const version = auth.sessionVersion;
      const fingerprint = ids.join(",");
      if (!preview.keys.has(fingerprint)) preview.keys.set(fingerprint, crypto.randomUUID());
      saving = true;
      errorBox.replaceChildren();
      update();
      try {
        const data = await schedules.confirmImport(preview.id, ids, preview.keys.get(fingerprint));
        if (!current(version)) return;
        const saved = data?.schedules;
        if (!Array.isArray(saved) || saved.length !== ids.length) throw new Error("Invalid import");
        // Older core builds returned Go field names for this response only.
        const savedIds = saved.map(item => {
          const id = item?.id === undefined ? item?.ID : item.id;
          if (!uuid(id) || (item.ID !== undefined && item.ID !== id)) throw new Error("Invalid import ID");
          return id.toLowerCase();
        });
        if (new Set(savedIds).size !== ids.length) throw new Error("Duplicate import ID");
      } catch (error) {
        if (!current(version)) return;
        saving = false;
        uncertain = !error.status || error.status >= 500;
        errorBox.append(message(uncertain ? "저장 결과를 확인할 수 없습니다. 일정 목록을 확인한 뒤 같은 선택으로 다시 시도하세요."
          : failure(error, "iCalendar 일정을 가져오지 못했습니다."), true));
        update();
        return;
      }
      reset();
      host.append(message(`가져오기를 완료했습니다. 총 ${ids.length}건`));
      void refresh();
    };
    update();
  }

  return panel;
}
