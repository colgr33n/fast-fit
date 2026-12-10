(() => {
  const STORAGE_KEY = "fast-fit-v1";
  const DEFAULTS = {
    schedule: { fastStart: "", eatingStart: "" },
    logs: [],
    weights: [],
    override: null,
    remindersEnabled: false,
    notified: {},
    theme: null,
  };
  const byId = (id) => document.getElementById(id);
  const today = new Date();
  const todayISO = dateToISO(today);
  let toastTimer;
  let storageMessage = "";
  let state = loadState();

  function dateToISO(date) {
    const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    return localDate.toISOString().slice(0, 10);
  }

  function isTime(value) {
    return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  }

  function scheduleIsConfigured(schedule) {
    return isTime(schedule.fastStart) && isTime(schedule.eatingStart) && schedule.fastStart !== schedule.eatingStart;
  }

  function loadState() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) return structuredClone(DEFAULTS);
      const parsed = JSON.parse(saved);
      if (!parsed || typeof parsed !== "object" || !parsed.schedule ||
        typeof parsed.schedule.fastStart !== "string" || typeof parsed.schedule.eatingStart !== "string") {
        throw new Error("Saved Fast Fit data has an unexpected format.");
      }
      const emptySchedule = parsed.schedule.fastStart === "" && parsed.schedule.eatingStart === "";
      if (!emptySchedule && !scheduleIsConfigured(parsed.schedule)) {
        throw new Error("The saved schedule is incomplete or invalid.");
      }
      return {
        schedule: { fastStart: parsed.schedule.fastStart, eatingStart: parsed.schedule.eatingStart },
        logs: Array.isArray(parsed.logs) ? parsed.logs.filter(validLog).slice(0, 100) : [],
        weights: Array.isArray(parsed.weights) ? parsed.weights.filter(validWeight).slice(0, 100) : [],
        override: validOverride(parsed.override) ? parsed.override : null,
        remindersEnabled: parsed.remindersEnabled === true,
        notified: parsed.notified && typeof parsed.notified === "object" ? parsed.notified : {},
        theme: ["dark", "light"].includes(parsed.theme) ? parsed.theme : null,
      };
    } catch (error) {
      storageMessage = `Saved data could not be read (${error.message}). New entries may not be saved until the browser data issue is resolved.`;
      return structuredClone(DEFAULTS);
    }
  }

  function validLog(item) {
    return item && typeof item.id === "string" && Number.isFinite(item.start) && Number.isFinite(item.end) &&
      item.end >= item.start && Number.isFinite(item.durationMinutes) && typeof item.date === "string";
  }

  function validWeight(item) {
    return item && typeof item.id === "string" && typeof item.date === "string" &&
      Number.isFinite(item.kg) && item.kg > 0;
  }

  function validOverride(value) {
    return value === null || (value && ["fasting", "eating"].includes(value.mode) &&
      Number.isFinite(value.startedAt) && Number.isFinite(value.until));
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      storageMessage = "";
      return true;
    } catch (error) {
      showToast(`Could not save your data in this browser: ${error.message}`);
      return false;
    }
  }

  function timeOnDate(date, time) {
    const [hour, minute] = time.split(":").map(Number);
    const result = new Date(date);
    result.setHours(hour, minute, 0, 0);
    return result;
  }

  function getSchedule(now = new Date()) {
    const events = [];
    for (let offset = -2; offset <= 2; offset += 1) {
      const date = new Date(now);
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() + offset);
      events.push({ type: "fasting", at: timeOnDate(date, state.schedule.fastStart) });
      events.push({ type: "eating", at: timeOnDate(date, state.schedule.eatingStart) });
    }
    events.sort((a, b) => a.at - b.at);
    const previous = [...events].reverse().find((event) => event.at <= now);
    const next = events.find((event) => event.at > now);
    return { previous, next };
  }

  function getCurrentPhase(now = new Date()) {
    const { previous, next } = getSchedule(now);
    let phase = previous?.type === "fasting" ? "fasting" : "eating";
    let startedAt = previous?.at.getTime() ?? now.getTime();
    let nextChange = next;
    let manuallySet = false;

    if (state.override && now.getTime() < state.override.until) {
      phase = state.override.mode;
      startedAt = state.override.startedAt;
      manuallySet = true;
      if (phase === "fasting") {
        const upcomingEating = getUpcomingEvent("eating", now);
        nextChange = upcomingEating;
      } else {
        nextChange = getUpcomingEvent("fasting", now);
      }
    } else if (state.override) {
      state.override = null;
      saveState();
    }
    return { phase, startedAt, nextChange, manuallySet };
  }

  function getUpcomingEvent(type, now) {
    const candidates = [];
    for (let offset = 0; offset <= 2; offset += 1) {
      const date = new Date(now);
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() + offset);
      const at = timeOnDate(date, type === "fasting" ? state.schedule.fastStart : state.schedule.eatingStart);
      if (at > now) candidates.push({ type, at });
    }
    return candidates.sort((a, b) => a.at - b.at)[0];
  }

  function formatClock(date) {
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
  }

  function formatDate(dateString, options = { month: "short", day: "numeric" }) {
    const [year, month, day] = dateString.split("-").map(Number);
    return new Intl.DateTimeFormat(undefined, options).format(new Date(year, month - 1, day));
  }

  function formatDuration(minutes) {
    const wholeMinutes = Math.max(0, Math.round(minutes));
    const hours = Math.floor(wholeMinutes / 60);
    const mins = wholeMinutes % 60;
    return hours ? `${hours}h ${mins}m` : `${mins} min`;
  }

  function formatTimer(milliseconds) {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remaining = seconds % 60;
    return [hours, minutes, remaining].map((part) => String(part).padStart(2, "0")).join(":");
  }

  function renderStatus() {
    const configured = scheduleIsConfigured(state.schedule);
    if (!configured) {
      const card = byId("statusCard");
      card.dataset.phase = "unset";
      const badge = byId("phaseBadge");
      const badgeDot = document.createElement("span");
      badgeDot.className = "status-dot";
      badge.replaceChildren(badgeDot, document.createTextNode("Schedule not set"));
      byId("statusCaption").textContent = "GET STARTED";
      byId("statusTitle").textContent = "Set a rhythm that feels right";
      byId("statusDescription").textContent = "Choose your own window times to see your current status.";
      byId("nextEventText").textContent = "Your schedule is a guide, not a rule.";
      byId("timerLabel").textContent = "YOUR DAILY RHYTHM";
      byId("elapsedTime").textContent = "—";
      byId("timerSubtext").textContent = "Set times below to get started";
      byId("startFastButton").hidden = true;
      byId("endFastButton").hidden = true;
      byId("actionHint").textContent = "No fasting duration is suggested by Fast Fit.";
      return;
    }
    const now = new Date();
    const current = getCurrentPhase(now);
    const fasting = current.phase === "fasting";
    const card = byId("statusCard");
    card.dataset.phase = current.phase;
    byId("statusCaption").textContent = "YOUR CURRENT WINDOW";
    const badge = byId("phaseBadge");
    const badgeDot = document.createElement("span");
    badgeDot.className = "status-dot";
    badge.replaceChildren(badgeDot, document.createTextNode(fasting ? "Fasting window" : "Eating window"));
    byId("statusTitle").textContent = fasting ? "You’re in your fasting window" : "You’re in your eating window";
    byId("statusDescription").textContent = fasting
      ? "Take it at your own pace. How you feel comes first."
      : "Make this time nourishing and comfortable for you.";
    byId("timerLabel").textContent = fasting ? "TIME FASTING" : "TIME IN THIS WINDOW";
    byId("elapsedTime").textContent = formatTimer(now.getTime() - current.startedAt);
    byId("timerSubtext").textContent = current.manuallySet ? "Since your check-in" : "Updates while this page is open";

    if (current.nextChange) {
      const eventLabel = current.nextChange.type === "fasting" ? "Your planned fast begins" : "Your eating window begins";
      byId("nextEventText").textContent = `${eventLabel} at ${formatClock(current.nextChange.at)}`;
    }
    byId("startFastButton").hidden = fasting;
    byId("endFastButton").hidden = !fasting;
    byId("actionHint").textContent = fasting ? "Feeling unwell? Stop and take care of yourself." : "Your schedule is a guide, not a rule.";
  }

  function renderHistory() {
    const container = byId("fastHistory");
    container.replaceChildren();
    const sorted = [...state.logs].sort((a, b) => b.end - a.end).slice(0, 5);
    if (!sorted.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "Your logged fasts will appear here. There’s no need to have a perfect streak.";
      container.append(empty);
      return;
    }
    for (const log of sorted) {
      const row = document.createElement("div");
      row.className = "fast-row";
      const main = document.createElement("div");
      main.className = "fast-row-main";
      const title = document.createElement("strong");
      title.textContent = formatDate(log.date, { weekday: "short", month: "short", day: "numeric" });
      const detail = document.createElement("span");
      detail.textContent = `Started ${formatClock(new Date(log.start))} · ended ${formatClock(new Date(log.end))}`;
      const duration = document.createElement("span");
      duration.className = "fast-duration";
      duration.textContent = formatDuration(log.durationMinutes);
      main.append(title, detail);
      row.append(main, duration);
      container.append(row);
    }
  }

  function renderWeight() {
    const chart = byId("weightChart");
    const history = byId("weightHistory");
    chart.replaceChildren();
    history.replaceChildren();
    const entries = [...state.weights].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const recent = entries.slice(-7);
    if (!recent.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state chart-empty";
      empty.textContent = "Add a check-in to see your trend.";
      chart.append(empty);
      byId("weightTrend").textContent = "No entries yet";
      return;
    }

    const min = Math.min(...recent.map((item) => item.kg));
    const max = Math.max(...recent.map((item) => item.kg));
    const range = Math.max(max - min, 1);
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "weight-chart-svg");
    svg.setAttribute("viewBox", "0 0 400 130");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `Weight trend from ${recent[0].kg.toFixed(1)} kilograms to ${recent[recent.length - 1].kg.toFixed(1)} kilograms across ${recent.length} entries.`);

    for (const y of [26, 65, 104]) {
      const guide = document.createElementNS(svgNS, "line");
      guide.setAttribute("x1", "12");
      guide.setAttribute("x2", "388");
      guide.setAttribute("y1", String(y));
      guide.setAttribute("y2", String(y));
      guide.setAttribute("class", "chart-grid-line");
      svg.append(guide);
    }

    const points = recent.map((entry, index) => {
      const x = recent.length === 1 ? 200 : 20 + (360 * index) / (recent.length - 1);
      const y = 100 - ((entry.kg - min) / range) * 67;
      return { x, y, entry };
    });
    const line = document.createElementNS(svgNS, "polyline");
    line.setAttribute("class", "chart-line");
    line.setAttribute("points", points.map((point) => `${point.x},${point.y}`).join(" "));
    svg.append(line);

    points.forEach(({ x, y, entry }, index) => {
      const point = document.createElementNS(svgNS, "circle");
      point.setAttribute("class", "chart-point");
      point.setAttribute("cx", String(x));
      point.setAttribute("cy", String(y));
      point.setAttribute("r", "4");
      const title = document.createElementNS(svgNS, "title");
      title.textContent = `${formatDate(entry.date)}: ${entry.kg.toFixed(1)} kg`;
      point.append(title);
      svg.append(point);
      if (index === 0 || index === points.length - 1) {
        const label = document.createElementNS(svgNS, "text");
        label.setAttribute("class", "chart-date");
        label.setAttribute("x", String(x));
        label.setAttribute("y", "122");
        label.setAttribute("text-anchor", index === 0 ? "start" : "end");
        label.textContent = formatDate(entry.date);
        svg.append(label);
      }
    });
    chart.append(svg);

    const first = recent[0];
    const last = recent[recent.length - 1];
    const change = last.kg - first.kg;
    byId("weightTrend").textContent = recent.length === 1
      ? `${last.kg.toFixed(1)} kg`
      : `Change: ${change > 0 ? "+" : ""}${change.toFixed(1)} kg`;

    [...recent].reverse().forEach((entry) => {
      const row = document.createElement("li");
      const date = document.createElement("span");
      date.textContent = formatDate(entry.date, { month: "short", day: "numeric" });
      const value = document.createElement("strong");
      value.textContent = `${entry.kg.toFixed(1)} kg`;
      row.append(date, value);
      history.append(row);
    });
  }

  function renderReminders() {
    const button = byId("reminderButton");
    const status = byId("reminderStatus");
    const description = byId("reminderDescription");
    if (!scheduleIsConfigured(state.schedule)) {
      button.disabled = true;
      button.textContent = "Set a schedule first";
      status.textContent = "Choose your own schedule before enabling reminders.";
      return;
    }
    if (!("Notification" in window) || !window.isSecureContext) {
      button.disabled = true;
      button.textContent = "Not supported";
      status.textContent = "Browser notifications are unavailable here. Your schedule and tracker still work.";
      return;
    }
    if (Notification.permission === "denied") {
      button.disabled = true;
      button.textContent = "Permission blocked";
      status.textContent = "Notifications are blocked by your browser. You can allow them in this site’s browser settings.";
      description.textContent = "Browser permission is needed for reminders.";
      return;
    }
    if (state.remindersEnabled && Notification.permission === "granted") {
      button.textContent = "Reminders on";
      status.textContent = "Reminders are enabled. They can alert only while this page is open; your browser may pause background tabs.";
      description.textContent = "You’ll get a nudge while this page is open.";
      return;
    }
    button.textContent = "Enable reminders";
    button.disabled = false;
    status.textContent = "Reminders only work while this page is open in a supported browser.";
  }

  function render() {
    byId("todayLabel").textContent = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "short", day: "numeric" }).format(new Date());
    byId("fastStartInput").value = state.schedule.fastStart;
    byId("eatingStartInput").value = state.schedule.eatingStart;
    byId("weightDateInput").value = todayISO;
    byId("weightDateInput").max = todayISO;
    renderStatus();
    renderHistory();
    renderWeight();
    renderReminders();
    if (storageMessage) showToast(storageMessage, 9000);
  }

  function showToast(message, duration = 3200) {
    const toast = byId("toast");
    toast.textContent = message;
    toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("is-visible"), duration);
  }

  function applyTheme() {
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isDark = state.theme ? state.theme === "dark" : prefersDark;
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
    byId("themeToggle").setAttribute("aria-label", `Switch to ${isDark ? "light" : "dark"} mode`);
    byId("themeToggle").setAttribute("aria-pressed", String(isDark));
    byId("themeIcon").textContent = isDark ? "☀" : "☾";
    byId("themeToggleLabel").textContent = isDark ? "Light mode" : "Dark mode";
    document.querySelector('meta[name="theme-color"]').content = isDark ? "#111a15" : "#f6f7f2";
  }

  function addLog(start, end) {
    const durationMinutes = Math.max(0, Math.round((end - start) / 60000));
    state.logs.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      start,
      end,
      durationMinutes,
      date: dateToISO(new Date(end)),
    });
    state.logs = state.logs.slice(-100);
    return durationMinutes;
  }

  byId("scheduleForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const fastStart = byId("fastStartInput").value;
    const eatingStart = byId("eatingStartInput").value;
    const message = byId("scheduleMessage");
    if (!scheduleIsConfigured({ fastStart, eatingStart })) {
      message.textContent = "Choose two different times for your window.";
      return;
    }
    state.schedule = { fastStart, eatingStart };
    state.override = null;
    if (saveState()) {
      message.textContent = "Schedule saved on this device.";
      renderStatus();
      renderReminders();
      showToast("Your daily rhythm is updated.");
      setTimeout(() => { message.textContent = ""; }, 3500);
    }
  });

  byId("startFastButton").addEventListener("click", () => {
    const now = new Date();
    const nextEating = getUpcomingEvent("eating", now);
    state.override = { mode: "fasting", startedAt: now.getTime(), until: nextEating.at.getTime() };
    if (saveState()) {
      renderStatus();
      showToast("Fast started. You can finish and log it whenever you choose.");
    }
  });

  byId("endFastButton").addEventListener("click", () => {
    const now = new Date();
    const current = getCurrentPhase(now);
    if (current.phase !== "fasting") return;
    const durationMinutes = addLog(current.startedAt, now.getTime());
    const nextFast = getUpcomingEvent("fasting", now);
    state.override = { mode: "eating", startedAt: now.getTime(), until: nextFast.at.getTime() };
    if (saveState()) {
      renderStatus();
      renderHistory();
      showToast(`Fast logged: ${formatDuration(durationMinutes)}. Take care of yourself.`);
    }
  });

  byId("weightForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const value = Number(byId("weightInput").value);
    const date = byId("weightDateInput").value;
    const message = byId("weightMessage");
    if (!Number.isFinite(value) || value <= 0 || value > 500 || !date) {
      message.textContent = "Enter a valid weight and date.";
      return;
    }
    state.weights.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, kg: value, date });
    state.weights = state.weights.slice(-100);
    if (saveState()) {
      byId("weightInput").value = "";
      message.textContent = "Check-in saved on this device.";
      renderWeight();
      showToast("Your check-in has been saved.");
      setTimeout(() => { message.textContent = ""; }, 3500);
    }
  });

  byId("reminderButton").addEventListener("click", async () => {
    if (!("Notification" in window)) return;
    if (Notification.permission === "denied") {
      renderReminders();
      return;
    }
    try {
      const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (permission === "granted") {
        state.remindersEnabled = true;
        if (saveState()) {
          renderReminders();
          showToast("Gentle reminders are enabled while this page is open.");
        }
      } else {
        renderReminders();
        byId("reminderStatus").textContent = "No problem—reminders are off. You can still use your schedule without notifications.";
      }
    } catch (error) {
      byId("reminderStatus").textContent = `Could not enable reminders: ${error.message}`;
    }
  });

  byId("themeToggle").addEventListener("click", () => {
    state.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    saveState();
    applyTheme();
  });

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (state.theme === null) applyTheme();
  });

  function checkReminder() {
    if (!scheduleIsConfigured(state.schedule) || !state.remindersEnabled || !("Notification" in window) || Notification.permission !== "granted") return;
    const now = new Date();
    for (const type of ["fasting", "eating"]) {
      const time = type === "fasting" ? state.schedule.fastStart : state.schedule.eatingStart;
      const at = timeOnDate(now, time);
      const difference = now.getTime() - at.getTime();
      if (difference < 0 || difference >= 60000) continue;
      const key = `${dateToISO(now)}-${type}`;
      if (state.notified[key]) continue;
      const message = type === "fasting"
        ? "Your planned fasting window is starting. Listen to your body and keep your plan flexible."
        : "Your eating window is starting. Take a moment for a comfortable, nourishing meal.";
      try {
        new Notification(type === "fasting" ? "Fast Fit · Your window is starting" : "Fast Fit · Your window is open", {
          body: message,
          tag: key,
        });
        state.notified[key] = true;
        const keys = Object.keys(state.notified).sort();
        if (keys.length > 14) keys.slice(0, keys.length - 14).forEach((oldKey) => delete state.notified[oldKey]);
        saveState();
      } catch (error) {
        state.remindersEnabled = false;
        saveState();
        renderReminders();
        byId("reminderStatus").textContent = `A browser notification could not be shown: ${error.message}. Your schedule and tracker still work.`;
      }
    }
  }

  applyTheme();
  render();
  checkReminder();
  window.setInterval(() => {
    renderStatus();
    checkReminder();
  }, 15000);
})();
