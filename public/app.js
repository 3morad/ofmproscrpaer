/* ================================================================
   OFM Pro Dashboard — Single-Page Application
   ================================================================ */

const NAV_ITEMS = [
  { key: "dashboard", icon: "⌂", label: "Dashboard" },
  { key: "scrape",    icon: "⚡", label: "Scrape" },
  { key: "discover",  icon: "◎", label: "Discover" },
  { key: "review",    icon: "☷", label: "Review" },
  { key: "runs",      icon: "☰", label: "Runs" },
  { key: "settings",  icon: "⚙", label: "Settings" },
];

/* ── API Client ─────────────────────────────────── */

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json", ...opts.headers },
    ...opts,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return res.json();
}

function connectSSE(path, handlers) {
  const source = new EventSource(`/api${path}`);
  for (const [event, fn] of Object.entries(handlers)) {
    if (event === "error") {
      source.addEventListener("error", (e) => {
        if (e.data) fn(JSON.parse(e.data));
        else fn({ message: "Connection lost" });
        source.close();
      });
    } else {
      source.addEventListener(event, (e) => fn(JSON.parse(e.data)));
    }
  }
  source.addEventListener("done", () => source.close());
  return source;
}

/* ── Helpers ────────────────────────────────────── */

function $(sel, parent = document) { return parent.querySelector(sel); }
function $$(sel, parent = document) { return [...parent.querySelectorAll(sel)]; }

function html(container, template) {
  container.innerHTML = template;
  return container;
}

function toast(message, type = "info") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  document.getElementById("toasts").appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function timeAgo(iso) {
  if (!iso) return "never";
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function shortDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function toggleMarkup(id, checked = false) {
  return `<label class="toggle"><input type="checkbox" id="${id}" ${checked ? "checked" : ""}><span class="toggle-track"></span></label>`;
}

const CSV_LABELS = { instagram: "Instagram", tiktok: "TikTok", x: "X" };
function csvLinks(csvUrls, cls = "btn btn-sm") {
  return Object.entries(csvUrls || {})
    .map(([p, url]) => `<a class="${cls}" href="${url}" download>${CSV_LABELS[p] || p} CSV</a>`)
    .join(" ");
}

/* ── Router ─────────────────────────────────────── */

const pages = {
  dashboard: renderDashboard,
  scrape: renderScrape,
  discover: renderDiscover,
  review: renderReview,
  runs: renderRuns,
  settings: renderSettings,
};

function navigate(page) {
  location.hash = `#/${page}`;
}

function currentPage() {
  return (location.hash.slice(2) || "dashboard").split("/")[0];
}

function route() {
  const page = currentPage();
  const fn = pages[page] || pages.dashboard;
  const content = document.getElementById("content");
  content.innerHTML = "";
  fn(content);
  $$(".nav-item", document.getElementById("nav")).forEach((el) => {
    el.classList.toggle("active", el.dataset.page === page);
  });
}

/* ── Init ───────────────────────────────────────── */

document.addEventListener("DOMContentLoaded", () => {
  const nav = document.getElementById("nav");
  nav.innerHTML = NAV_ITEMS.map((item) =>
    `<a href="#/${item.key}" data-page="${item.key}" class="nav-item">
      <span class="nav-icon">${item.icon}</span>
      <span>${item.label}</span>
    </a>`
  ).join("");

  window.addEventListener("hashchange", route);
  route();
});

/* ── Status Updater ─────────────────────────────── */

function setGlobalStatus(state, label) {
  const pill = document.getElementById("globalStatus");
  if (!pill) return;
  const dot = pill.querySelector(".status-dot");
  const lbl = pill.querySelector(".status-label");
  const stopBtn = document.getElementById("globalStopBtn");
  dot.className = `status-dot ${state}`;
  lbl.textContent = label;
  if (stopBtn) stopBtn.style.display = state === "running" ? "" : "none";
}

window.stopOperation = async function() {
  try {
    const result = await api("/operation/stop", { method: "POST" });
    if (result.stopped) {
      toast(`Stopping ${result.operation}...`, "success");
      appendLog({ level: "info", message: `Stop requested for ${result.operation}.` });
    } else {
      toast("No active operation to stop.");
    }
  } catch (err) {
    toast(err.message, "error");
  }
};

/* ================================================================
   PAGE: Dashboard
   ================================================================ */

async function renderDashboard(el) {
  html(el, `<div class="page-enter">
    <h1 class="page-title">Dashboard</h1>
    <p class="page-desc">Pipeline overview and quick actions</p>
    <div class="pipeline" id="pipeline"></div>
    <div class="stat-grid" id="stats"></div>
    <div class="section mt-lg">
      <div class="section-title">Last Run</div>
      <div class="card" id="lastRunCard">
        <div class="empty-state"><p>Loading...</p></div>
      </div>
    </div>
  </div>`);

  try {
    const status = await api("/status");
    renderPipeline(status);
    renderDashboardStats(status);
    renderLastRun(status);
  } catch (err) {
    toast(err.message, "error");
  }
}

function renderPipeline(status) {
  const steps = [
    {
      key: "login", icon: "🔑", label: "Login",
      state: status.loginCheck ? "done" : "idle",
      meta: status.loginCheck ? timeAgo(status.loginCheck.checkedAt) : "not logged in",
    },
    {
      key: "discover", icon: "🔍", label: "Discover",
      state: status.discovery ? "done" : "idle",
      meta: status.discovery
        ? `${status.discovery.counts.creators}c / ${status.discovery.counts.accounts}a`
        : "not run",
    },
    {
      key: "scrape", icon: "📈", label: "Scrape",
      state: status.lastRun ? (status.lastRun.failureCount > 0 ? "failed" : "done") : "idle",
      meta: status.lastRun ? timeAgo(status.lastRun.endedAt) : "not run",
    },
    {
      key: "sync", icon: "🔄", label: "Sync",
      state: status.lastRun?.mode === "scrape" ? "idle" : status.lastRun ? "done" : "idle",
      meta: status.lastRun?.mode === "sync" ? timeAgo(status.lastRun.endedAt) : "not synced",
    },
  ];

  if (status.activeOperation) {
    const active = steps.find((s) => s.key === status.activeOperation);
    if (active) { active.state = "active"; active.meta = "running..."; }
    setGlobalStatus("running", status.activeOperation);
  } else {
    setGlobalStatus("idle", "Idle");
  }

  const pipeline = document.getElementById("pipeline");
  pipeline.innerHTML = steps.map((s) => `
    <div class="pipeline-step ${s.state}" data-nav="${s.key === 'login' ? 'scrape' : s.key}" onclick="location.hash='#/${s.key === 'login' ? 'scrape' : s.key}'">
      <div class="pipe-icon">${s.icon}</div>
      <span class="pipe-label">${s.label}</span>
      <span class="pipe-meta">${s.meta}</span>
    </div>
  `).join("");
}

function renderDashboardStats(status) {
  const run = status.lastRun;
  const s = run?.summary || {};
  const items = [
    { value: s.scrapedAccounts ?? "—", label: "Accounts Scraped" },
    { value: s.failedAccounts ?? "—", label: "Failures" },
    { value: s.historyRows ?? "—", label: "History Rows" },
    { value: s.topVideos ?? "—", label: "Top Videos" },
  ];

  document.getElementById("stats").innerHTML = items.map((item) => `
    <div class="stat-card">
      <div class="stat-value">${item.value}</div>
      <div class="stat-label">${item.label}</div>
    </div>
  `).join("");
}

function renderLastRun(status) {
  const card = document.getElementById("lastRunCard");
  const run = status.lastRun;
  if (!run) {
    card.innerHTML = `<div class="empty-state">
      <div class="empty-icon">&#9776;</div>
      <p>No runs yet. Start by logging in and running a scrape.</p>
    </div>`;
    return;
  }
  card.innerHTML = `
    <div class="detail-grid">
      <span class="detail-key">Run ID</span>
      <span class="detail-val">${run.runId}</span>
      <span class="detail-key">Mode</span>
      <span class="detail-val">${run.mode || "—"}</span>
      <span class="detail-key">Started</span>
      <span class="detail-val">${shortDate(run.startedAt)}</span>
      <span class="detail-key">Ended</span>
      <span class="detail-val">${shortDate(run.endedAt)}</span>
      <span class="detail-key">Accounts</span>
      <span class="detail-val">${run.summary?.scrapedAccounts ?? 0} / ${run.summary?.requestedAccounts ?? 0}</span>
      <span class="detail-key">Failures</span>
      <span class="detail-val ${run.failureCount > 0 ? 'error-text' : ''}">${run.failureCount}</span>
    </div>
    ${csvLinks(run.csvUrls) ? `<div class="result-actions">${csvLinks(run.csvUrls, "btn btn-primary")}</div>` : ""}
  `;
}

/* ================================================================
   PAGE: Scrape
   ================================================================ */

function renderScrape(el) {
  html(el, `<div class="page-enter">
    <h1 class="page-title">Scrape & Sync</h1>
    <p class="page-desc">Run analytics scraping and Airtable sync</p>

    <div class="card mb-lg">
      <div class="section-title">Login Session</div>
      <p class="dim small mb-md" id="loginStatus">Checking...</p>
      <div class="btn-group" id="loginActions"></div>
    </div>

    <div class="card mb-lg">
      <div class="section-title">Scrape Options</div>
      <div class="form-grid mb-md">
        <div class="form-group">
          <label class="form-label">Account Filter</label>
          <input type="text" class="form-input" id="scrapeAccount" placeholder="creator or account name">
        </div>
        <div class="form-group">
          <label class="form-label">Limit</label>
          <input type="number" class="form-input" id="scrapeLimit" placeholder="all">
        </div>
      </div>
      <div class="flex gap-md items-center mb-md">
        <div class="toggle-row gap-md flex items-center">
          <span class="toggle-label small">Dry Run</span>
          ${toggleMarkup("scrapeDryRun", false)}
        </div>
        <div class="toggle-row gap-md flex items-center" style="margin-left:1.5rem">
          <span class="toggle-label small">Headless</span>
          ${toggleMarkup("scrapeHeadless", false)}
        </div>
      </div>
      <div class="btn-group">
        <button class="btn btn-primary" id="btnScrape" onclick="startScrape()">Run Scrape</button>
        <button class="btn" id="btnSync" onclick="startSync()">Scrape + Sync</button>
        <button class="btn btn-danger" id="btnStopScrape" onclick="stopOperation()" style="display:none">Stop</button>
      </div>
    </div>

    <div class="card mb-lg">
      <div class="section-title">Performance → Airtable Dashboard</div>
      <p class="dim small mb-md">Upsert daily metrics into the <span class="mono">Performance</span> table (matched to Accounts by creator). Uses the Account Filter / Limit above.</p>
      <div class="btn-group">
        <button class="btn" id="btnPerfDry" onclick="startPerformance(true)">Preview Match (Dry-run)</button>
        <button class="btn btn-primary" id="btnPerf" onclick="startPerformance(false)">Scrape &rarr; Performance</button>
        <button class="btn btn-danger" id="btnStopPerf" onclick="stopOperation()" style="display:none">Stop</button>
      </div>
    </div>

    <div class="terminal" id="scrapeTerminal" style="display:none">
      <div class="terminal-header">
        <div class="terminal-dots"><span></span><span></span><span></span></div>
        <span class="terminal-title" id="terminalTitle">output</span>
      </div>
      <div class="terminal-body" id="scrapeLog"></div>
    </div>

    <div class="card mt-lg" id="scrapeResult" style="display:none">
      <div class="section-title">Result</div>
      <div id="scrapeResultBody"></div>
    </div>
  </div>`);

  loadLoginStatus();
}

async function loadLoginStatus() {
  try {
    const status = await api("/status");
    const el = document.getElementById("loginStatus");
    const actions = document.getElementById("loginActions");
    if (!el) return;

    if (status.loginSessionOpen) {
      el.textContent = "Browser is open — log in to OFM Pro, then click Complete.";
      actions.innerHTML = `
        <button class="btn btn-primary" onclick="completeLogin()">Complete Login</button>
        <button class="btn btn-danger btn-sm" onclick="cancelLogin()">Cancel</button>
      `;
    } else if (status.loginCheck) {
      el.innerHTML = `Last login: <span class="mono">${shortDate(status.loginCheck.checkedAt)}</span>`;
      actions.innerHTML = `<button class="btn btn-sm" onclick="openLogin()">Re-login</button>`;
    } else {
      el.textContent = "No login session saved. Open OFM Pro to log in.";
      actions.innerHTML = `<button class="btn btn-primary" onclick="openLogin()">Open OFM Pro</button>`;
    }
  } catch {}
}

window.openLogin = async function() {
  try {
    await api("/login/open", { method: "POST" });
    toast("Browser opened — log in to OFM Pro", "success");
    loadLoginStatus();
  } catch (err) { toast(err.message, "error"); }
};

window.completeLogin = async function() {
  try {
    const result = await api("/login/complete", { method: "POST" });
    toast(`Login saved (${result.title || result.url})`, "success");
    loadLoginStatus();
  } catch (err) { toast(err.message, "error"); }
};

window.cancelLogin = async function() {
  try {
    await api("/login/cancel", { method: "POST" });
    toast("Login cancelled");
    loadLoginStatus();
  } catch (err) { toast(err.message, "error"); }
};

function scrapeQueryString(isSync) {
  const params = new URLSearchParams();
  const account = document.getElementById("scrapeAccount")?.value;
  const limit = document.getElementById("scrapeLimit")?.value;
  const dryRun = document.getElementById("scrapeDryRun")?.checked;
  const headless = document.getElementById("scrapeHeadless")?.checked;
  if (account) params.set("account", account);
  if (limit) params.set("limit", limit);
  if (!isSync && dryRun) params.set("dryRun", "true");
  if (headless) params.set("headless", "true");
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function showTerminal(title) {
  const terminal = document.getElementById("scrapeTerminal");
  const log = document.getElementById("scrapeLog");
  const titleEl = document.getElementById("terminalTitle");
  terminal.style.display = "";
  log.innerHTML = "";
  titleEl.textContent = title || "output";
  document.getElementById("scrapeResult").style.display = "none";
}

function appendLog(data) {
  const log = document.getElementById("scrapeLog");
  if (!log) return;
  const line = document.createElement("div");
  line.className = `log-line ${data.level || "info"}`;
  line.textContent = data.message;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

function showResult(data) {
  const card = document.getElementById("scrapeResult");
  const body = document.getElementById("scrapeResultBody");
  if (!card || !body) return;
  card.style.display = "";
  const links = csvLinks(data.csvUrls, "btn btn-primary");
  const entries = Object.entries(data).filter(([key]) => !["csvUrl", "csvUrls", "csv"].includes(key));
  body.innerHTML = `<div class="detail-grid">
    ${entries.map(([k, v]) =>
      `<span class="detail-key">${k}</span><span class="detail-val">${typeof v === "object" ? JSON.stringify(v) : v}</span>`
    ).join("")}
  </div>
  ${links ? `<div class="result-actions">${links}</div>` : ""}`;
}

function setButtonsDisabled(disabled) {
  const ids = ["btnScrape", "btnSync", "btnPerf", "btnPerfDry"];
  ids.forEach((id) => {
    const btn = document.getElementById(id);
    if (btn) btn.disabled = disabled;
  });
  ["btnStopScrape", "btnStopPerf"].forEach((id) => {
    const stopBtn = document.getElementById(id);
    if (stopBtn) stopBtn.style.display = disabled ? "" : "none";
  });
}

window.startScrape = function() {
  showTerminal("scrape");
  setButtonsDisabled(true);
  setGlobalStatus("running", "Scraping");
  let stopped = false;

  connectSSE(`/stream/scrape${scrapeQueryString(false)}`, {
    log: appendLog,
    started: (d) => appendLog({ level: "info", message: `Run started: ${d.runId}` }),
    result: (d) => showResult(d),
    stopped: (d) => {
      stopped = true;
      appendLog({ level: "info", message: d.message || "Scrape stopped." });
      toast("Scrape stopped");
    },
    error: (d) => {
      appendLog({ level: "error", message: d.message });
      toast(d.message, "error");
      setButtonsDisabled(false);
      setGlobalStatus("error", "Error");
    },
    done: () => {
      appendLog({ level: stopped ? "info" : "success", message: stopped ? "Scrape stopped." : "Scrape complete." });
      setButtonsDisabled(false);
      setGlobalStatus(stopped ? "idle" : "success", stopped ? "Stopped" : "Done");
    },
  });
};

window.startSync = function() {
  showTerminal("sync");
  setButtonsDisabled(true);
  setGlobalStatus("running", "Syncing");
  let stopped = false;

  connectSSE(`/stream/sync${scrapeQueryString(true)}`, {
    log: appendLog,
    started: (d) => appendLog({ level: "info", message: `Run started: ${d.runId}` }),
    result: (d) => showResult(d),
    stopped: (d) => {
      stopped = true;
      appendLog({ level: "info", message: d.message || "Sync stopped." });
      toast("Sync stopped");
    },
    error: (d) => {
      appendLog({ level: "error", message: d.message });
      toast(d.message, "error");
      setButtonsDisabled(false);
      setGlobalStatus("error", "Error");
    },
    done: () => {
      appendLog({ level: stopped ? "info" : "success", message: stopped ? "Sync stopped." : "Sync complete." });
      setButtonsDisabled(false);
      setGlobalStatus(stopped ? "idle" : "success", stopped ? "Stopped" : "Done");
    },
  });
};

window.startPerformance = function(dryRun) {
  showTerminal(dryRun ? "performance (dry-run)" : "performance");
  setButtonsDisabled(true);
  setGlobalStatus("running", dryRun ? "Previewing" : "Performance");
  let stopped = false;

  const params = new URLSearchParams();
  const account = document.getElementById("scrapeAccount")?.value;
  const limit = document.getElementById("scrapeLimit")?.value;
  const headless = document.getElementById("scrapeHeadless")?.checked;
  if (account) params.set("account", account);
  if (limit) params.set("limit", limit);
  if (headless) params.set("headless", "true");
  if (dryRun) {
    params.set("dryRun", "true");
    params.set("fromLast", "true"); // preview against last run — no re-scrape
  }
  const qs = params.toString();

  connectSSE(`/stream/performance${qs ? `?${qs}` : ""}`, {
    log: appendLog,
    started: (d) => appendLog({ level: "info", message: `Run started: ${d.runId}` }),
    result: (d) => showPerformanceResult(d),
    stopped: (d) => {
      stopped = true;
      appendLog({ level: "info", message: d.message || "Performance sync stopped." });
      toast("Stopped");
    },
    error: (d) => {
      appendLog({ level: "error", message: d.message });
      toast(d.message, "error");
      setButtonsDisabled(false);
      setGlobalStatus("error", "Error");
    },
    done: () => {
      appendLog({ level: stopped ? "info" : "success", message: stopped ? "Stopped." : "Performance sync complete." });
      setButtonsDisabled(false);
      setGlobalStatus(stopped ? "idle" : "success", stopped ? "Stopped" : "Done");
    },
  });
};

function showPerformanceResult(d) {
  const card = document.getElementById("scrapeResult");
  const body = document.getElementById("scrapeResultBody");
  if (!card || !body) return;
  card.style.display = "";
  const methods = Object.entries(d.matchMethods || {}).map(([k, v]) => `${k}: ${v}`).join(", ") || "—";
  const unmatched = d.unmatched || [];
  const wouldCreate = d.wouldCreate || [];
  const unmatchedRows = unmatched.map((u) =>
    `<tr><td class="mono">${u.creator || "?"}</td><td>${u.handle || ""}</td></tr>`
  ).join("");
  const wouldCreateRows = wouldCreate.map((u) =>
    `<tr><td class="mono">${u.creator || "?"}</td><td>${u.platform || ""}</td><td>${u.handle || ""}</td></tr>`
  ).join("");

  body.innerHTML = `
    <div class="detail-grid">
      <span class="detail-key">Mode</span><span class="detail-val">${d.dryRun ? "DRY-RUN — nothing written" : "Synced to Airtable"}</span>
      <span class="detail-key">Rows ${d.dryRun ? "to upsert" : "upserted"}</span><span class="detail-val">${d.dryRun ? d.candidateRows : d.performanceRowsUpserted} / ${d.candidateRows}</span>
      <span class="detail-key">Accounts matched</span><span class="detail-val">${d.matchedAccounts} <span class="dim">(unmatched ${d.unmatchedAccounts})</span></span>
      ${d.createdAccounts ? `<span class="detail-key">Accounts auto-created</span><span class="detail-val accent">${d.createdAccounts}</span>` : ""}
      ${d.wouldCreateAccounts ? `<span class="detail-key">Would auto-create</span><span class="detail-val accent">${d.wouldCreateAccounts}</span>` : ""}
      <span class="detail-key">Match methods</span><span class="detail-val">${methods}</span>
      <span class="detail-key">Since date</span><span class="detail-val">${d.sinceDate || "—"}</span>
      ${Object.entries(d.perPlatform || {}).map(([p, info]) =>
        `<span class="detail-key">${p}</span><span class="detail-val mono">${d.dryRun ? info.candidateRows : info.rowsUpserted}/${info.candidateRows} → ${info.table}</span>`
      ).join("")}
    </div>
    ${wouldCreateRows ? `<div class="section-title mt-lg">Would auto-create in Airtable (${d.wouldCreateAccounts})</div>
      <div class="table-wrap"><table>
        <thead><tr><th>Creator</th><th>Platform</th><th>Handle</th></tr></thead>
        <tbody>${wouldCreateRows}</tbody>
      </table></div>` : ""}
    ${unmatchedRows ? `<div class="section-title mt-lg">Unmatched — creator not in Airtable (${d.unmatchedAccounts})</div>
      <div class="table-wrap"><table>
        <thead><tr><th>Creator</th><th>Handle</th></tr></thead>
        <tbody>${unmatchedRows}</tbody>
      </table></div>` : ""}
  `;
}

/* ================================================================
   PAGE: Discover
   ================================================================ */

function renderDiscover(el) {
  html(el, `<div class="page-enter">
    <h1 class="page-title">Discover</h1>
    <p class="page-desc">Auto-discover creators and accounts from OFM Pro</p>

    <div class="card mb-lg">
      <div class="flex items-center justify-between mb-md">
        <div class="section-title mb-sm">Discovery Status</div>
        <span id="discoverBadge"></span>
      </div>
      <div id="discoverInfo" class="dim small mb-md">Loading...</div>
      <div class="flex gap-md items-center mb-md">
        <span class="toggle-label small">Headless</span>
        ${toggleMarkup("discoverHeadless", false)}
      </div>
      <div class="btn-group">
        <button class="btn btn-primary" id="btnDiscover" onclick="startDiscover()">Run Discovery</button>
        <button class="btn btn-danger" id="btnStopDiscover" onclick="stopOperation()" style="display:none">Stop</button>
      </div>
    </div>

    <div class="terminal" id="discoverTerminal" style="display:none">
      <div class="terminal-header">
        <div class="terminal-dots"><span></span><span></span><span></span></div>
        <span class="terminal-title">discovery</span>
      </div>
      <div class="terminal-body" id="discoverLog"></div>
    </div>
  </div>`);

  loadDiscoverStatus();
}

async function loadDiscoverStatus() {
  try {
    const status = await api("/status");
    const info = document.getElementById("discoverInfo");
    const badge = document.getElementById("discoverBadge");
    if (!info) return;

    if (status.discovery) {
      const d = status.discovery;
      info.innerHTML = `Found <strong>${d.counts.creators}</strong> creators and <strong>${d.counts.accounts}</strong> accounts. ${d.counts.needsReview > 0 ? `<span class="accent">${d.counts.needsReview} need review.</span>` : ""}`;
      badge.innerHTML = d.reviewed
        ? `<span class="badge badge-success">Reviewed</span>`
        : `<span class="badge badge-warn">Needs Review</span>`;
    } else {
      info.textContent = "No discovery has been run yet.";
      badge.innerHTML = `<span class="badge badge-neutral">Not run</span>`;
    }
  } catch {}
}

window.startDiscover = function() {
  const terminal = document.getElementById("discoverTerminal");
  const log = document.getElementById("discoverLog");
  terminal.style.display = "";
  log.innerHTML = "";
  document.getElementById("btnDiscover").disabled = true;
  document.getElementById("btnStopDiscover").style.display = "";
  setGlobalStatus("running", "Discovering");
  let stopped = false;

  const headless = document.getElementById("discoverHeadless")?.checked;
  connectSSE(`/stream/discover${headless ? "?headless=true" : ""}`, {
    log: (d) => {
      const line = document.createElement("div");
      line.className = `log-line ${d.level}`;
      line.textContent = d.message;
      log.appendChild(line);
      log.scrollTop = log.scrollHeight;
    },
    result: (d) => {
      const line = document.createElement("div");
      line.className = "log-line success";
      line.textContent = `Discovery complete: ${d.counts.creators} creators, ${d.counts.accounts} accounts`;
      log.appendChild(line);
    },
    stopped: (d) => {
      stopped = true;
      const line = document.createElement("div");
      line.className = "log-line info";
      line.textContent = d.message || "Discovery stopped.";
      log.appendChild(line);
      toast("Discovery stopped");
    },
    error: (d) => {
      toast(d.message, "error");
      document.getElementById("btnDiscover").disabled = false;
      document.getElementById("btnStopDiscover").style.display = "none";
      setGlobalStatus("error", "Error");
    },
    done: () => {
      document.getElementById("btnDiscover").disabled = false;
      document.getElementById("btnStopDiscover").style.display = "none";
      setGlobalStatus(stopped ? "idle" : "success", stopped ? "Stopped" : "Done");
      loadDiscoverStatus();
      if (!stopped) toast("Discovery complete", "success");
    },
  });
};

/* ================================================================
   PAGE: Review
   ================================================================ */

let reviewData = null;

async function renderReview(el) {
  html(el, `<div class="page-enter">
    <h1 class="page-title">Discovery Review</h1>
    <p class="page-desc">Edit and approve discovered accounts before syncing</p>
    <div id="reviewContent"><div class="empty-state"><p>Loading...</p></div></div>
  </div>`);

  try {
    reviewData = await api("/review");
    if (!reviewData) {
      document.getElementById("reviewContent").innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">◎</div>
          <p>No discovery review file found. Run discovery first.</p>
        </div>`;
      return;
    }
    renderReviewContent();
  } catch (err) {
    toast(err.message, "error");
  }
}

function renderReviewContent() {
  const c = document.getElementById("reviewContent");
  const accounts = reviewData.accounts || [];

  c.innerHTML = `
    <div class="card mb-lg">
      <div class="flex items-center justify-between">
        <div>
          <span class="mono">${reviewData.counts?.creators || 0}</span> <span class="dim small">creators</span>
          &nbsp;&middot;&nbsp;
          <span class="mono">${reviewData.counts?.accounts || 0}</span> <span class="dim small">accounts</span>
          &nbsp;&middot;&nbsp;
          <span class="mono accent">${reviewData.counts?.needsReview || 0}</span> <span class="dim small">need review</span>
        </div>
        <div class="btn-group">
          <button class="btn btn-sm" onclick="markAllReviewed()">Mark All Reviewed</button>
          <button class="btn btn-primary btn-sm" onclick="saveReview()">Save Changes</button>
        </div>
      </div>
    </div>

    <div class="filter-bar">
      <input type="text" class="form-input" id="reviewFilter" placeholder="Filter accounts..." oninput="filterReviewTable()">
      <span class="filter-count" id="reviewCount">${accounts.length} accounts</span>
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Account Key</th>
            <th>Handle</th>
            <th>Platform</th>
            <th>Creator</th>
            <th>Active</th>
            <th>Review</th>
          </tr>
        </thead>
        <tbody id="reviewTableBody">
          ${accounts.map((a, i) => reviewRow(a, i)).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function reviewRow(account, index) {
  return `<tr data-index="${index}" data-searchable="${[account.accountKey, account.handle, account.platform, account.creatorKey].join(" ").toLowerCase()}">
    <td class="mono">${account.accountKey || ""}</td>
    <td><input class="form-input" data-field="handle" data-index="${index}" value="${esc(account.handle || "")}"></td>
    <td><input class="form-input" data-field="platform" data-index="${index}" value="${esc(account.platform || "")}" style="max-width:120px"></td>
    <td><input class="form-input" data-field="creatorKey" data-index="${index}" value="${esc(account.creatorKey || "")}"></td>
    <td><button type="button" class="status-toggle ${account.active !== false ? "on" : "off"}" data-index="${index}" onclick="toggleActive(${index})">${account.active !== false ? "Active" : "Inactive"}</button></td>
    <td>${account.needsReview ? '<span class="badge badge-warn">Needs Review</span>' : '<span class="badge badge-success">OK</span>'}</td>
  </tr>`;
}

function toggleInput(id, checked) {
  return `<input type="checkbox" id="${id}" ${checked ? "checked" : ""}><span class="toggle-track"></span>`;
}

function esc(str) {
  return str.replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

window.filterReviewTable = function() {
  const filter = document.getElementById("reviewFilter")?.value.toLowerCase() || "";
  const rows = $$("#reviewTableBody tr");
  let visible = 0;
  rows.forEach((row) => {
    const match = !filter || row.dataset.searchable.includes(filter);
    row.style.display = match ? "" : "none";
    if (match) visible++;
  });
  const count = document.getElementById("reviewCount");
  if (count) count.textContent = `${visible} / ${rows.length} accounts`;
};

window.toggleActive = function(index) {
  if (!reviewData) return;
  const account = reviewData.accounts[index];
  account.active = account.active === false;
  const btn = document.querySelector(`.status-toggle[data-index="${index}"]`);
  if (btn) {
    const on = account.active !== false;
    btn.classList.toggle("on", on);
    btn.classList.toggle("off", !on);
    btn.textContent = on ? "Active" : "Inactive";
  }
};

window.markAllReviewed = function() {
  if (!reviewData) return;
  reviewData.reviewed = true;
  reviewData.status = "reviewed";
  reviewData.accounts.forEach((a) => { a.needsReview = false; });
  renderReviewContent();
  toast("Marked all as reviewed");
};

window.saveReview = async function() {
  if (!reviewData) return;
  $$("#reviewTableBody input[data-field]").forEach((input) => {
    const idx = Number(input.dataset.index);
    reviewData.accounts[idx][input.dataset.field] = input.value;
  });
  // `active` is already kept in sync by toggleActive().

  try {
    await api("/review", { method: "PUT", body: JSON.stringify(reviewData) });
    toast("Review saved", "success");
  } catch (err) {
    toast(err.message, "error");
  }
};

/* ================================================================
   PAGE: Runs
   ================================================================ */

async function renderRuns(el) {
  html(el, `<div class="page-enter">
    <h1 class="page-title">Runs</h1>
    <p class="page-desc">Past scrape and sync runs</p>
    <div id="runsList"><div class="empty-state"><p>Loading...</p></div></div>
  </div>`);

  try {
    const runs = await api("/runs");
    const container = document.getElementById("runsList");
    if (!runs.length) {
      container.innerHTML = `<div class="empty-state">
        <div class="empty-icon">&#9776;</div>
        <p>No runs found yet.</p>
      </div>`;
      return;
    }

    container.innerHTML = `<div class="table-wrap"><table>
      <thead><tr>
        <th>Run ID</th>
        <th>Mode</th>
        <th>Started</th>
        <th>Accounts</th>
        <th>Failures</th>
        <th>Synced</th>
        <th>CSV</th>
        <th></th>
      </tr></thead>
      <tbody>
        ${runs.map((run) => `
          <tr>
            <td class="mono">${run.runId}</td>
            <td><span class="badge ${run.dryRun ? "badge-warn" : "badge-info"}">${run.mode || "scrape"}</span></td>
            <td>${shortDate(run.startedAt)}</td>
            <td>${run.summary?.scrapedAccounts ?? "—"} / ${run.summary?.requestedAccounts ?? "—"}</td>
            <td class="${run.failureCount > 0 ? "error-text" : ""}">${run.failureCount}</td>
            <td>${run.synced ? '<span class="badge badge-success">Yes</span>' : '<span class="badge badge-neutral">No</span>'}</td>
            <td>${csvLinks(run.csvUrls) || '<span class="badge badge-neutral">No</span>'}</td>
            <td><button class="btn btn-sm" onclick="viewRun('${run.dir}')">Details</button></td>
          </tr>
        `).join("")}
      </tbody>
    </table></div>`;
  } catch (err) {
    toast(err.message, "error");
  }
}

window.viewRun = async function(dir) {
  try {
    const run = await api(`/runs/${encodeURIComponent(dir)}`);
    const el = document.getElementById("runsList");
    el.innerHTML = `
      <button class="btn btn-sm mb-lg" onclick="renderRuns(document.getElementById('content'))">&larr; Back to Runs</button>
      <div class="card mb-lg">
        <div class="section-title">Run Details</div>
        <div class="detail-grid">
          <span class="detail-key">Run ID</span><span class="detail-val">${run.runId}</span>
          <span class="detail-key">Mode</span><span class="detail-val">${run.mode || "—"}</span>
          <span class="detail-key">Started</span><span class="detail-val">${shortDate(run.startedAt)}</span>
          <span class="detail-key">Ended</span><span class="detail-val">${shortDate(run.endedAt)}</span>
          <span class="detail-key">Accounts</span><span class="detail-val">${run.summary?.scrapedAccounts ?? 0} / ${run.summary?.requestedAccounts ?? 0}</span>
          <span class="detail-key">History Rows</span><span class="detail-val">${run.summary?.historyRows ?? 0}</span>
          <span class="detail-key">Top Videos</span><span class="detail-val">${run.summary?.topVideos ?? 0}</span>
          <span class="detail-key">Failures</span><span class="detail-val ${(run.failures?.length || 0) > 0 ? "error-text" : ""}">${run.failures?.length || 0}</span>
        </div>
        ${csvLinks(run.csvUrls) ? `<div class="result-actions">${csvLinks(run.csvUrls, "btn btn-primary")}</div>` : ""}
      </div>

      ${run.syncSummary ? `<div class="card mb-lg">
        <div class="section-title">Sync Summary</div>
        <div class="detail-grid">
          ${Object.entries(run.syncSummary).map(([k, v]) =>
            `<span class="detail-key">${k}</span><span class="detail-val">${v}</span>`
          ).join("")}
        </div>
      </div>` : ""}

      ${run.failures?.length ? `<div class="card mb-lg">
        <div class="section-title">Failures</div>
        <div class="table-wrap"><table>
          <thead><tr><th>Account</th><th>Handle</th><th>Error</th></tr></thead>
          <tbody>
            ${run.failures.map((f) => `
              <tr>
                <td class="mono">${f.accountKey || "—"}</td>
                <td>${f.handle || "—"}</td>
                <td class="error-text">${f.error || "—"}</td>
              </tr>
            `).join("")}
          </tbody>
        </table></div>
      </div>` : ""}

      ${run.accounts?.length ? `<div class="card">
        <div class="section-title">Scraped Accounts (${run.accounts.length})</div>
        <div class="table-wrap"><table>
          <thead><tr><th>Account</th><th>Handle</th><th>History Rows</th><th>Top Videos</th></tr></thead>
          <tbody>
            ${run.accounts.map((a) => `
              <tr>
                <td class="mono">${a.account?.accountKey || "—"}</td>
                <td>${a.account?.handle || "—"}</td>
                <td>${a.history?.length ?? 0}</td>
                <td>${a.topVideos?.length ?? 0}</td>
              </tr>
            `).join("")}
          </tbody>
        </table></div>
      </div>` : ""}
    `;
  } catch (err) {
    toast(err.message, "error");
  }
};

/* ================================================================
   PAGE: Settings
   ================================================================ */

async function renderSettings(el) {
  html(el, `<div class="page-enter">
    <h1 class="page-title">Settings</h1>
    <p class="page-desc">Credentials, scraper options, and Airtable configuration</p>
    <div id="settingsContent"><div class="empty-state"><p>Loading...</p></div></div>
  </div>`);

  try {
    const config = await api("/config");
    renderSettingsForm(config);
  } catch (err) {
    toast(err.message, "error");
  }
}

function renderSettingsForm(config) {
  const c = document.getElementById("settingsContent");
  const env = config.env;
  const s = config.settings;

  c.innerHTML = `
    <!-- Airtable Credentials -->
    <div class="card mb-lg">
      <div class="card-header"><span class="card-label">Airtable Credentials</span></div>
      <div class="form-grid">
        <div class="form-group">
          <label class="form-label">Token</label>
          <div class="input-row">
            <input type="password" class="form-input" id="cfgAirtableToken" value="${esc(env.AIRTABLE_TOKEN)}" placeholder="pat_xxxxxxxxx">
            <button class="btn btn-sm" onclick="togglePassword('cfgAirtableToken', this)">\u{1F441}</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">Base ID</label>
          <input type="text" class="form-input" id="cfgAirtableBaseId" value="${esc(env.AIRTABLE_BASE_ID)}" placeholder="appxxxxxxxxxxxxxx">
        </div>
        <div class="form-group">
          <label class="form-label">Performance Base ID</label>
          <input type="text" class="form-input" id="cfgPerfBaseId" value="${esc(env.PERFORMANCE_BASE_ID || "")}" placeholder="app7A0FIh2akSwLue">
        </div>
      </div>
    </div>

    <!-- OFM Settings -->
    <div class="card mb-lg">
      <div class="card-header"><span class="card-label">OFM Pro Settings</span></div>
      <div class="form-grid">
        <div class="form-group">
          <label class="form-label">Base URL</label>
          <input type="text" class="form-input" id="cfgBaseUrl" value="${esc(s.ofm.baseUrl)}">
        </div>
        <div class="form-group">
          <label class="form-label">Date Range</label>
          <input type="text" class="form-input" id="cfgDateRange" value="${esc(s.ofm.dateRangeLabel)}">
        </div>
        <div class="form-group">
          <label class="form-label">Nav Timeout (ms)</label>
          <input type="number" class="form-input" id="cfgNavTimeout" value="${s.ofm.navigationTimeoutMs}">
        </div>
        <div class="form-group">
          <div class="toggle-row">
            <span class="form-label">Headless Mode</span>
            ${toggleMarkup("cfgHeadless", s.ofm.headless)}
          </div>
        </div>
      </div>
    </div>

    <!-- Table Names -->
    <div class="card mb-lg">
      <div class="card-header"><span class="card-label">Airtable Table Names</span></div>
      <div class="form-grid">
        ${["CREATORS", "ACCOUNTS", "DAILY_SNAPSHOTS", "TOP_VIDEOS", "DAILY_INSIGHTS", "RUNS"].map((t) => `
          <div class="form-group">
            <label class="form-label">${t.replace(/_/g, " ")}</label>
            <input type="text" class="form-input" id="cfgTable_${t}" value="${esc(env[`AIRTABLE_TABLE_${t}`] || "")}">
          </div>
        `).join("")}
      </div>
    </div>

    <!-- Discovery -->
    <div class="card mb-lg">
      <div class="card-header"><span class="card-label">Discovery</span></div>
      <div class="form-grid">
        <div class="form-group">
          <label class="form-label">Expected Creators</label>
          <input type="number" class="form-input" id="cfgExpCreators" value="${s.discovery.expectedCreatorCount}">
        </div>
        <div class="form-group">
          <label class="form-label">Expected Accounts</label>
          <input type="number" class="form-input" id="cfgExpAccounts" value="${s.discovery.expectedAccountCount}">
        </div>
        <div class="form-group">
          <label class="form-label">Minimum Creators</label>
          <input type="number" class="form-input" id="cfgMinCreators" value="${s.discovery.minimumCreatorCount}">
        </div>
        <div class="form-group">
          <label class="form-label">Minimum Accounts</label>
          <input type="number" class="form-input" id="cfgMinAccounts" value="${s.discovery.minimumAccountCount}">
        </div>
        <div class="form-group">
          <div class="toggle-row">
            <span class="form-label">Require Review Before Sync</span>
            ${toggleMarkup("cfgRequireReview", s.discovery.requireReviewBeforeSync)}
          </div>
        </div>
      </div>
    </div>

    <!-- Scrape -->
    <div class="card mb-lg">
      <div class="card-header"><span class="card-label">Scrape</span></div>
      <div class="form-grid">
        <div class="form-group">
          <label class="form-label">Retry Count</label>
          <input type="number" class="form-input" id="cfgRetryCount" value="${s.scrape.retryCount}">
        </div>
        <div class="form-group">
          <label class="form-label">Retry Delay (ms)</label>
          <input type="number" class="form-input" id="cfgRetryDelay" value="${s.scrape.retryDelayMs}">
        </div>
        <div class="form-group">
          <label class="form-label">Concurrency</label>
          <input type="number" class="form-input" id="cfgConcurrency" value="${s.scrape.accountConcurrency}">
        </div>
        <div class="form-group">
          <label class="form-label">Max History Pages</label>
          <input type="number" class="form-input" id="cfgMaxHistory" value="${s.scrape.maxHistoryPages}">
        </div>
        <div class="form-group">
          <div class="toggle-row">
            <span class="form-label">Capture Screenshots</span>
            ${toggleMarkup("cfgScreenshots", s.scrape.captureScreenshots)}
          </div>
        </div>
      </div>
    </div>

    <!-- Airtable Sync -->
    <div class="card mb-lg">
      <div class="card-header"><span class="card-label">Airtable Sync</span></div>
      <div class="form-grid">
        <div class="form-group">
          <label class="form-label">Batch Size</label>
          <input type="number" class="form-input" id="cfgBatchSize" value="${s.airtable.batchSize}">
        </div>
        <div class="form-group">
          <label class="form-label">Requests / Second</label>
          <input type="number" class="form-input" id="cfgReqPerSec" value="${s.airtable.requestsPerSecond}">
        </div>
        <div class="form-group">
          <div class="toggle-row">
            <span class="form-label">Typecast</span>
            ${toggleMarkup("cfgTypecast", s.airtable.typecast)}
          </div>
        </div>
        <div class="form-group">
          <div class="toggle-row">
            <span class="form-label">Link Records</span>
            ${toggleMarkup("cfgLinkRecords", s.airtable.linkRecords)}
          </div>
        </div>
      </div>
    </div>

    <div class="flex justify-between items-center">
      <span class="dim small">Changes are saved to <span class="mono">.env</span> and <span class="mono">config/settings.json</span></span>
      <button class="btn btn-primary" onclick="saveSettings()">Save All Settings</button>
    </div>
  `;
}

window.togglePassword = function(inputId, btn) {
  const input = document.getElementById(inputId);
  if (input.type === "password") {
    input.type = "text";
    btn.textContent = "\u{1F648}";
  } else {
    input.type = "password";
    btn.textContent = "\u{1F441}";
  }
};

window.saveSettings = async function() {
  const val = (id) => document.getElementById(id)?.value ?? "";
  const checked = (id) => document.getElementById(id)?.checked ?? false;
  const num = (id) => Number(val(id));

  const env = {
    OFM_BASE_URL: val("cfgBaseUrl"),
    AIRTABLE_TOKEN: val("cfgAirtableToken"),
    AIRTABLE_BASE_ID: val("cfgAirtableBaseId"),
    PERFORMANCE_BASE_ID: val("cfgPerfBaseId"),
    AIRTABLE_TABLE_CREATORS: val("cfgTable_CREATORS"),
    AIRTABLE_TABLE_ACCOUNTS: val("cfgTable_ACCOUNTS"),
    AIRTABLE_TABLE_DAILY_SNAPSHOTS: val("cfgTable_DAILY_SNAPSHOTS"),
    AIRTABLE_TABLE_TOP_VIDEOS: val("cfgTable_TOP_VIDEOS"),
    AIRTABLE_TABLE_DAILY_INSIGHTS: val("cfgTable_DAILY_INSIGHTS"),
    AIRTABLE_TABLE_RUNS: val("cfgTable_RUNS"),
    EXPECTED_CREATOR_COUNT: val("cfgExpCreators"),
    EXPECTED_ACCOUNT_COUNT: val("cfgExpAccounts"),
  };

  const settings = {
    ofm: {
      baseUrl: val("cfgBaseUrl"),
      headless: checked("cfgHeadless"),
      dateRangeLabel: val("cfgDateRange"),
      navigationTimeoutMs: num("cfgNavTimeout"),
    },
    discovery: {
      requireReviewBeforeSync: checked("cfgRequireReview"),
      expectedCreatorCount: num("cfgExpCreators"),
      expectedAccountCount: num("cfgExpAccounts"),
      minimumCreatorCount: num("cfgMinCreators"),
      minimumAccountCount: num("cfgMinAccounts"),
    },
    scrape: {
      retryCount: num("cfgRetryCount"),
      retryDelayMs: num("cfgRetryDelay"),
      accountConcurrency: num("cfgConcurrency"),
      captureScreenshots: checked("cfgScreenshots"),
      maxHistoryPages: num("cfgMaxHistory"),
    },
    airtable: {
      batchSize: num("cfgBatchSize"),
      requestsPerSecond: num("cfgReqPerSec"),
      typecast: checked("cfgTypecast"),
      linkRecords: checked("cfgLinkRecords"),
    },
  };

  try {
    await api("/config", { method: "PUT", body: JSON.stringify({ env, settings }) });
    toast("Settings saved", "success");
  } catch (err) {
    toast(err.message, "error");
  }
};
