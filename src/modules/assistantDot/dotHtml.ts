/**
 * Builds the self-contained HTML document loaded inside the frameless transparent
 * Electron BrowserWindow for the Floating Assistant Dot.
 *
 * Pure vanilla DOM + SVG (zero framework overhead) communicating with the
 * Obsidian plugin over a local 127.0.0.1 HTTP + SSE bridge.
 */
export function buildFloatingDotHtml(bridgeBaseUrl: string, token: string): string {
    const safeUrl = JSON.stringify(bridgeBaseUrl);
    const safeToken = JSON.stringify(token);

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  :root {
    --dot-size: 50px;
    --surface-alpha: 0.92;
    --accent: #7c6ff7;
    --ready: #10b981;
    --error: #ef4444;
    --text: #f4f4f6;
    --muted: #9ca3af;
    --border: rgba(255, 255, 255, 0.14);
  }
  * {
    box-sizing: border-box;
    user-select: none;
    -webkit-user-select: none;
  }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: var(--text);
  }
  #root {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 6px;
  }

  /* Collapsed Floating Dot */
  .dot-shell {
    position: relative;
    width: var(--dot-size);
    height: var(--dot-size);
    border-radius: 999px;
    background: rgba(28, 28, 30, var(--surface-alpha));
    border: 0.5px solid var(--border);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    touch-action: none;
    transition: transform 0.15s ease, box-shadow 0.2s ease;
  }
  .dot-shell:hover {
    transform: scale(1.04);
  }
  .dot-shell.is-ready {
    box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.45), 0 8px 24px rgba(0, 0, 0, 0.45);
    animation: wopPulse 2s ease-in-out infinite;
  }
  .dot-shell.is-error {
    box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.5), 0 8px 24px rgba(0, 0, 0, 0.45);
  }
  @keyframes wopPulse {
    0%, 100% { box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.35), 0 8px 24px rgba(0, 0, 0, 0.45); }
    50% { box-shadow: 0 0 0 6px rgba(16, 185, 129, 0.12), 0 8px 24px rgba(0, 0, 0, 0.45); }
  }
  .dot-ring {
    position: absolute;
    inset: -2px;
    width: calc(100% + 4px);
    height: calc(100% + 4px);
    transform: rotate(-90deg);
    pointer-events: none;
  }
  .dot-ring-track {
    fill: none;
    stroke: rgba(255, 255, 255, 0.1);
    stroke-width: 2.5;
  }
  .dot-ring-progress {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2.8;
    stroke-linecap: round;
    transition: stroke-dashoffset 0.25s linear, stroke 0.2s ease;
  }
  .dot-shell.is-ready .dot-ring-progress {
    stroke: var(--ready);
  }
  .dot-shell.is-error .dot-ring-progress {
    stroke: var(--error);
  }
  .dot-core {
    width: 12px;
    height: 12px;
    border-radius: 999px;
    background: linear-gradient(135deg, #a78bfa, #6366f1);
    box-shadow: 0 0 10px rgba(124, 111, 247, 0.7);
  }
  .dot-shell.is-ready .dot-core {
    background: linear-gradient(135deg, #34d399, #10b981);
    box-shadow: 0 0 10px rgba(16, 185, 129, 0.8);
  }
  .dot-badge {
    position: absolute;
    top: -3px;
    right: -3px;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--ready);
    color: #06281c;
    font-size: 11px;
    font-weight: 700;
    display: none;
    align-items: center;
    justify-content: center;
    border: 1.5px solid #1c1c1e;
  }
  .dot-badge.is-visible {
    display: flex;
  }

  /* Expanded iOS-style Card */
  .card {
    width: 100%;
    height: 100%;
    border-radius: 16px;
    background: rgba(28, 28, 30, var(--surface-alpha));
    border: 0.5px solid var(--border);
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.55);
    display: none;
    flex-direction: column;
    overflow: hidden;
  }
  .card.is-open {
    display: flex;
  }
  .card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px 8px;
    border-bottom: 0.5px solid rgba(255, 255, 255, 0.08);
  }
  .card-title-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.01em;
  }
  .icon-btn {
    border: none;
    background: rgba(255, 255, 255, 0.08);
    color: var(--text);
    width: 24px;
    height: 24px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 12px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .icon-btn:hover {
    background: rgba(255, 255, 255, 0.16);
  }
  .card-body {
    flex: 1;
    padding: 10px 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow-y: auto;
  }
  .mode-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .mode-btn {
    position: relative;
    border: 0.5px solid rgba(255, 255, 255, 0.1);
    background: rgba(255, 255, 255, 0.06);
    color: var(--text);
    border-radius: 12px;
    padding: 14px 10px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    transition: background 0.15s ease, border-color 0.15s ease;
  }
  .mode-btn:hover {
    background: rgba(255, 255, 255, 0.13);
    border-color: rgba(255, 255, 255, 0.22);
  }
  .mode-btn-icon {
    font-size: 18px;
    line-height: 1;
  }
  .mode-btn-pill {
    position: absolute;
    top: 6px;
    right: 6px;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--ready);
    color: #06281c;
    font-weight: 700;
  }
  .panel-form {
    display: flex;
    gap: 6px;
  }
  .panel-input {
    flex: 1;
    min-width: 0;
    border: 0.5px solid rgba(255, 255, 255, 0.16);
    background: rgba(0, 0, 0, 0.32);
    color: var(--text);
    border-radius: 9px;
    padding: 7px 10px;
    font-size: 12px;
    outline: none;
    user-select: text;
    -webkit-user-select: text;
  }
  .panel-input:focus {
    border-color: var(--accent);
  }
  .panel-submit {
    border: none;
    background: var(--accent);
    color: #fff;
    border-radius: 9px;
    padding: 7px 12px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .panel-submit:hover {
    filter: brightness(1.08);
  }
  .list-filter-bar {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .list-filter-btn {
    flex: 1;
    border: 0.5px solid rgba(255, 255, 255, 0.12);
    background: rgba(255, 255, 255, 0.04);
    color: var(--muted);
    border-radius: 7px;
    padding: 4px 8px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .list-filter-btn.is-active {
    background: rgba(124, 111, 247, 0.28);
    border-color: rgba(124, 111, 247, 0.65);
    color: var(--text);
  }
  .job-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
    overflow-y: auto;
    flex: 1;
    min-height: 0;
  }
  .job-item {
    border: 0.5px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.04);
    border-radius: 9px;
    padding: 7px 9px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    cursor: pointer;
    text-align: left;
    color: var(--text);
    width: 100%;
    outline: none;
  }
  .job-item:hover {
    background: rgba(255, 255, 255, 0.1);
  }
  .job-item:focus-visible {
    border-color: var(--accent);
    background: rgba(255, 255, 255, 0.1);
  }
  .job-main {
    min-width: 0;
    flex: 1;
  }
  .job-title {
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .job-meta {
    font-size: 10px;
    color: var(--muted);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .job-status {
    font-size: 10px;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 999px;
    white-space: nowrap;
    background: rgba(255, 255, 255, 0.1);
    color: var(--text);
  }
  .job-status.is-ready {
    background: rgba(16, 185, 129, 0.22);
    color: #6ee7b7;
  }
  .job-status.is-error {
    background: rgba(239, 68, 68, 0.22);
    color: #fca5a5;
  }
  .job-actions {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
  }
  .job-retry-btn {
    border: 0.5px solid rgba(255, 255, 255, 0.2);
    background: rgba(124, 111, 247, 0.28);
    color: #e0e7ff;
    font-size: 10px;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 999px;
    cursor: pointer;
  }
  .job-retry-btn:hover {
    background: rgba(124, 111, 247, 0.55);
  }
  .empty-state {
    font-size: 11px;
    color: var(--muted);
    text-align: center;
    padding: 18px 8px;
  }
  .stage-footer {
    font-size: 11px;
    color: var(--muted);
    padding: 6px 12px 9px;
    border-top: 0.5px solid rgba(255, 255, 255, 0.07);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
</head>
<body>
<div id="root">
  <div id="dot" class="dot-shell" title="WOP Assistant (drag to move, click to open)">
    <svg class="dot-ring" viewBox="0 0 56 56">
      <circle class="dot-ring-track" cx="28" cy="28" r="25"></circle>
      <circle id="ring-progress" class="dot-ring-progress" cx="28" cy="28" r="25"></circle>
    </svg>
    <div class="dot-core"></div>
    <div id="dot-badge" class="dot-badge">0</div>
  </div>

  <div id="card" class="card">
    <div class="card-header">
      <div class="card-title-wrap">
        <button id="back-btn" class="icon-btn" style="display:none" title="Back">&#8592;</button>
        <span id="card-title">Assistant</span>
      </div>
      <button id="close-btn" class="icon-btn" title="Collapse">&#10005;</button>
    </div>
    <div id="card-body" class="card-body"></div>
    <div id="stage-footer" class="stage-footer" style="display:none"></div>
  </div>
</div>

<script>
(function() {
  const BASE = ${safeUrl};
  const TOKEN = ${safeToken};
  const CIRCUMFERENCE = 2 * Math.PI * 25;

  const dotEl = document.getElementById("dot");
  const ringEl = document.getElementById("ring-progress");
  const badgeEl = document.getElementById("dot-badge");
  const cardEl = document.getElementById("card");
  const cardTitleEl = document.getElementById("card-title");
  const cardBodyEl = document.getElementById("card-body");
  const backBtn = document.getElementById("back-btn");
  const closeBtn = document.getElementById("close-btn");
  const stageFooterEl = document.getElementById("stage-footer");

  ringEl.style.strokeDasharray = String(CIRCUMFERENCE);
  ringEl.style.strokeDashoffset = String(CIRCUMFERENCE);

  let snapshot = null;
  let view = "collapsed"; // "collapsed" | "menu" | "panel"
  let activeModeId = null;
  const listFilterByMode = Object.create(null);
  let expandedAt = 0;

  let renderedView = null;
  let renderedModeId = null;
  let panelRefs = null;

  function getModeFilter(modeId) {
    return listFilterByMode[modeId] || "session";
  }

  async function post(path, body) {
    try {
      await fetch(BASE + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Wop-Token": TOKEN,
        },
        body: JSON.stringify(body || {}),
      });
    } catch (_) {}
  }

  function formatTime(ts) {
    try {
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return "";
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch (_) {
      return "";
    }
  }

  function applyActivity() {
    if (!snapshot) return;
    const { dotSize, opacity } = snapshot.appearance;
    document.documentElement.style.setProperty("--dot-size", dotSize + "px");
    document.documentElement.style.setProperty("--surface-alpha", String(opacity));

    const act = snapshot.activity;
    const pct = act.state === "ready" || act.state === "error"
      ? 100
      : Math.max(0, Math.min(100, act.progress || 0));
    const offset = CIRCUMFERENCE * (1 - pct / 100);
    ringEl.style.strokeDashoffset = String(act.state === "idle" ? CIRCUMFERENCE : offset);

    dotEl.classList.toggle("is-ready", act.state === "ready");
    dotEl.classList.toggle("is-error", act.state === "error");

    if (act.unreadCount > 0) {
      badgeEl.textContent = String(act.unreadCount);
      badgeEl.classList.add("is-visible");
    } else {
      badgeEl.classList.remove("is-visible");
    }

    if (act.stageLabel && act.state === "running") {
      stageFooterEl.textContent = act.stageLabel + " (" + Math.round(pct) + "%)";
      stageFooterEl.style.display = "block";
    } else {
      stageFooterEl.style.display = "none";
    }
  }

  function collapseLocal() {
    view = "collapsed";
    activeModeId = null;
    renderedView = null;
    renderedModeId = null;
    panelRefs = null;
    cardEl.classList.remove("is-open");
    dotEl.style.display = "flex";
    if (window.innerWidth > 120 || window.innerHeight > 120) {
      post("/ui/expand", { expanded: false });
    }
  }

  function setView(nextView, modeId) {
    if (nextView === "collapsed") {
      collapseLocal();
      post("/ui/expand", { expanded: false });
      return;
    }

    view = nextView;
    activeModeId = modeId || null;
    expandedAt = Date.now();
    dotEl.style.display = "none";
    cardEl.classList.add("is-open");
    post("/ui/expand", { expanded: true });
    renderCard();
  }

  function patchPanelList(mode) {
    if (!panelRefs || !snapshot) return;
    const prevScrollTop = panelRefs.listEl.scrollTop;
    const currentFilter = getModeFilter(mode.id);
    const allItems = snapshot.itemsByMode[mode.id] || [];
    const sessionItems = allItems.filter((it) => it.isSession !== false);
    const historyItems = allItems.filter((it) => it.status === "ready");

    panelRefs.sessionTab.textContent = "Session (" + sessionItems.length + ")";
    panelRefs.sessionTab.classList.toggle("is-active", currentFilter === "session");

    panelRefs.allTab.textContent = "All history (" + historyItems.length + ")";
    panelRefs.allTab.classList.toggle("is-active", currentFilter === "all");

    const listEl = panelRefs.listEl;
    listEl.replaceChildren();
    const items = currentFilter === "all" ? historyItems : sessionItems;

    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent =
        currentFilter === "all"
          ? (mode.emptyHistoryText || "No saved history yet.")
          : (mode.emptyListText || "No recent items in this session.");
      listEl.appendChild(empty);
    } else {
      items.forEach((item) => {
        const row = document.createElement("div");
        row.className = "job-item";
        row.setAttribute("role", "button");
        row.tabIndex = 0;
        if (item.errorMessage) {
          row.title = item.errorMessage;
        }

        const main = document.createElement("div");
        main.className = "job-main";

        const title = document.createElement("div");
        title.className = "job-title";
        title.textContent = item.title;
        main.appendChild(title);

        const meta = document.createElement("div");
        meta.className = "job-meta";
        const metaParts = [];
        if (item.subtitle) metaParts.push(item.subtitle);
        if (item.status === "error" && item.errorMessage) metaParts.push(item.errorMessage);
        const timeStr = formatTime(item.timestamp);
        if (timeStr) metaParts.push(timeStr);
        meta.textContent = metaParts.join(" • ");
        main.appendChild(meta);

        const status = document.createElement("span");
        status.className = "job-status" + (item.status === "ready" ? " is-ready" : item.status === "error" ? " is-error" : "");
        status.textContent = item.status === "ready"
          ? "Ready"
          : item.status === "error"
            ? "Error"
            : item.status === "queued"
              ? "Queued"
              : Math.round(item.progress) + "%";

        row.appendChild(main);
        const rightWrap = document.createElement("div");
        rightWrap.className = "job-actions";
        if (item.status === "error" && mode.hasRetry) {
          const retryBtn = document.createElement("button");
          retryBtn.type = "button";
          retryBtn.className = "job-retry-btn";
          retryBtn.textContent = "Retry";
          retryBtn.addEventListener("click", (evt) => {
            evt.stopPropagation();
            setView("collapsed");
            post("/mode/retry", { modeId: mode.id, itemId: item.id });
          });
          retryBtn.addEventListener("keydown", (evt) => {
            evt.stopPropagation();
          });
          rightWrap.appendChild(retryBtn);
        }
        rightWrap.appendChild(status);
        row.appendChild(rightWrap);

        const openItem = () => {
          setView("collapsed");
          post("/mode/item", { modeId: mode.id, itemId: item.id });
        };
        row.addEventListener("click", openItem);
        row.addEventListener("keydown", (evt) => {
          if (evt.key === "Enter" || evt.key === " ") {
            evt.preventDefault();
            openItem();
          }
        });
        listEl.appendChild(row);
      });
    }

    listEl.scrollTop = prevScrollTop;
  }

  function renderCard() {
    if (!snapshot) {
      if (renderedView !== "loading") {
        renderedView = "loading";
        renderedModeId = null;
        panelRefs = null;
        backBtn.style.display = "none";
        cardTitleEl.textContent = "WOP Assistant";
        cardBodyEl.replaceChildren();
        const loading = document.createElement("div");
        loading.className = "empty-state";
        loading.textContent = "Loading…";
        cardBodyEl.appendChild(loading);
      }
      return;
    }

    if (view === "menu") {
      renderedView = "menu";
      renderedModeId = null;
      panelRefs = null;
      cardBodyEl.replaceChildren();
      backBtn.style.display = "none";
      cardTitleEl.textContent = "WOP Assistant";

      if (!snapshot.modes || snapshot.modes.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "No assistant modes are enabled.";
        cardBodyEl.appendChild(empty);
        return;
      }

      const grid = document.createElement("div");
      grid.className = "mode-grid";

      snapshot.modes.forEach((mode) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mode-btn";

        const icon = document.createElement("div");
        icon.className = "mode-btn-icon";
        icon.textContent = mode.icon || "•";
        btn.appendChild(icon);

        const label = document.createElement("div");
        label.textContent = mode.label;
        btn.appendChild(label);

        if (mode.unreadCount > 0) {
          const pill = document.createElement("span");
          pill.className = "mode-btn-pill";
          pill.textContent = String(mode.unreadCount);
          btn.appendChild(pill);
        }

        btn.addEventListener("click", () => {
          if (mode.hasPanel) {
            setView("panel", mode.id);
          } else {
            setView("collapsed");
            post("/mode/trigger", { modeId: mode.id });
          }
        });
        grid.appendChild(btn);
      });

      cardBodyEl.appendChild(grid);
      return;
    }

    if (view === "panel" && activeModeId) {
      const mode = snapshot.modes.find((m) => m.id === activeModeId);
      if (!mode) {
        setView("menu");
        return;
      }

      backBtn.style.display = "inline-flex";
      cardTitleEl.textContent = mode.label;

      if (renderedView !== "panel" || renderedModeId !== mode.id || !panelRefs) {
        cardBodyEl.replaceChildren();

        const form = document.createElement("form");
        form.className = "panel-form";

        const input = document.createElement("input");
        input.className = "panel-input";
        input.type = "text";
        input.placeholder = mode.inputPlaceholder || "Enter input...";
        form.appendChild(input);

        const submitBtn = document.createElement("button");
        submitBtn.className = "panel-submit";
        submitBtn.type = "submit";
        submitBtn.textContent = mode.submitLabel || "Run";
        form.appendChild(submitBtn);

        form.addEventListener("submit", (evt) => {
          evt.preventDefault();
          const value = input.value.trim();
          if (!value) return;
          input.value = "";
          // Zero waiting: collapse immediately on submit.
          setView("collapsed");
          post("/mode/submit", { modeId: mode.id, value });
        });

        cardBodyEl.appendChild(form);
        setTimeout(() => input.focus(), 30);

        const filterBar = document.createElement("div");
        filterBar.className = "list-filter-bar";

        const sessionTab = document.createElement("button");
        sessionTab.type = "button";
        sessionTab.className = "list-filter-btn";
        sessionTab.addEventListener("click", () => {
          listFilterByMode[mode.id] = "session";
          patchPanelList(mode);
        });

        const allTab = document.createElement("button");
        allTab.type = "button";
        allTab.className = "list-filter-btn";
        allTab.addEventListener("click", () => {
          listFilterByMode[mode.id] = "all";
          patchPanelList(mode);
        });

        filterBar.appendChild(sessionTab);
        filterBar.appendChild(allTab);
        cardBodyEl.appendChild(filterBar);

        const listEl = document.createElement("div");
        listEl.className = "job-list";
        cardBodyEl.appendChild(listEl);

        renderedView = "panel";
        renderedModeId = mode.id;
        panelRefs = {
          modeId: mode.id,
          input,
          submitBtn,
          sessionTab,
          allTab,
          listEl,
        };
      } else {
        panelRefs.input.placeholder = mode.inputPlaceholder || "Enter input...";
        panelRefs.submitBtn.textContent = mode.submitLabel || "Run";
      }

      patchPanelList(mode);
    }
  }

  // Smooth Pointer Events dragging driven by the visible dotWindow's rAF
  // with 1-in-flight backpressure so dragging stays 60fps even when Obsidian is minimized.
  let dragging = false;
  let moved = false;
  let dragStarted = false;
  let dragInFlight = false;
  let dragDirty = false;
  let dragRafId = null;
  let activePointerId = null;
  let dragStartScreenX = 0;
  let dragStartScreenY = 0;
  let dragOffsetX = 0;
  let dragOffsetY = 0;

  function scheduleDragTick() {
    if (!dragStarted || dragInFlight || dragRafId !== null) return;
    dragRafId = requestAnimationFrame(() => {
      dragRafId = null;
      if (!dragStarted || !dragDirty || dragInFlight) return;
      dragDirty = false;
      dragInFlight = true;
      post("/ui/drag", {}).finally(() => {
        dragInFlight = false;
        if (dragStarted && dragDirty) {
          scheduleDragTick();
        }
      });
    });
  }

  function endDrag(shouldPersist) {
    if (!dragging) return;
    const wasMoved = moved;
    const wasDragStarted = dragStarted;
    dragging = false;
    dragStarted = false;
    dragDirty = false;
    if (dragRafId !== null) {
      cancelAnimationFrame(dragRafId);
      dragRafId = null;
    }
    if (activePointerId !== null) {
      try {
        if (dotEl.hasPointerCapture && dotEl.hasPointerCapture(activePointerId)) {
          dotEl.releasePointerCapture(activePointerId);
        }
      } catch (_) {}
      activePointerId = null;
    }
    if (wasDragStarted) {
      post("/ui/drag-end", { persist: Boolean(shouldPersist && wasMoved) });
    }
  }

  dotEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (view === "collapsed" && (window.innerWidth > 120 || window.innerHeight > 120)) {
      post("/ui/expand", { expanded: false });
    }
    dragging = true;
    moved = false;
    dragStarted = false;
    dragDirty = false;
    activePointerId = e.pointerId;
    dragStartScreenX = e.screenX;
    dragStartScreenY = e.screenY;
    dragOffsetX = Math.round(e.clientX);
    dragOffsetY = Math.round(e.clientY);
    try {
      dotEl.setPointerCapture(e.pointerId);
    } catch (_) {}
  });

  dotEl.addEventListener("pointermove", (e) => {
    if (!dragging || e.pointerId !== activePointerId) return;
    if (!moved && Math.hypot(e.screenX - dragStartScreenX, e.screenY - dragStartScreenY) < 4) {
      return;
    }
    moved = true;
    if (!dragStarted) {
      dragStarted = true;
      dragInFlight = true;
      post("/ui/drag-start", { offsetX: dragOffsetX, offsetY: dragOffsetY }).finally(() => {
        dragInFlight = false;
        if (dragStarted && dragDirty) {
          scheduleDragTick();
        }
      });
      return;
    }
    dragDirty = true;
    scheduleDragTick();
  });

  dotEl.addEventListener("pointerup", (e) => {
    if (e.pointerId !== activePointerId) return;
    endDrag(true);
  });

  dotEl.addEventListener("pointercancel", (e) => {
    if (e.pointerId !== activePointerId) return;
    endDrag(true);
  });

  dotEl.addEventListener("click", () => {
    if (moved) {
      moved = false;
      return;
    }
    setView("menu");
  });

  backBtn.addEventListener("click", () => setView("menu"));
  closeBtn.addEventListener("click", () => setView("collapsed"));

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && view !== "collapsed") {
      setView("collapsed");
    }
  });

  // Reset drag state and auto-collapse the expanded floating menu when clicking outside the window.
  window.addEventListener("blur", () => {
    if (dragging) {
      endDrag(true);
    }
    if (view !== "collapsed" && Date.now() - expandedAt > 180) {
      setView("collapsed");
    }
  });

  let eventSource = null;
  let reconnectTimer = null;
  let reconnectDelay = 1000;
  let unloading = false;
  const MAX_RECONNECT_DELAY = 30000;

  function connectEvents() {
    if (unloading) return;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (eventSource) {
      try { eventSource.close(); } catch (_) {}
    }

    const es = new EventSource(BASE + "/events?token=" + encodeURIComponent(TOKEN));
    eventSource = es;

    es.onopen = () => {
      reconnectDelay = 1000;
    };

    es.onmessage = (evt) => {
      try {
        snapshot = JSON.parse(evt.data);
        applyActivity();
        if (snapshot && snapshot.isExpanded === false && view !== "collapsed" && Date.now() - expandedAt > 500) {
          collapseLocal();
          return;
        }
        if (view !== "collapsed") {
          renderCard();
        }
      } catch (_) {}
    };

    es.addEventListener("collapse", () => {
      if (view !== "collapsed") {
        collapseLocal();
      }
    });

    es.onerror = () => {
      if (eventSource === es) {
        eventSource = null;
      }
      try { es.close(); } catch (_) {}
      if (unloading) return;
      const delay = reconnectDelay;
      reconnectDelay = Math.min(MAX_RECONNECT_DELAY, reconnectDelay * 2);
      reconnectTimer = setTimeout(connectEvents, delay);
    };
  }

  window.addEventListener("beforeunload", () => {
    unloading = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (eventSource) {
      try { eventSource.close(); } catch (_) {}
      eventSource = null;
    }
  });

  fetch(BASE + "/state?token=" + encodeURIComponent(TOKEN))
    .then((r) => r.json())
    .then((data) => {
      snapshot = data;
      applyActivity();
      if (view !== "collapsed") {
        renderCard();
      }
    })
    .catch(() => {});

  connectEvents();
})();
</script>
</body>
</html>`;
}
