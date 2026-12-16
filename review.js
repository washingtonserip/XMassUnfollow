const $ = (id) => document.getElementById(id);
const { fields, countRangeError } = XMassSettings;
let tabId = null;
let polling = null;
let renderedVersion = -1;
let activeView = "scan";
let cacheEntries = [];
let cacheOwner = "";
let cacheBusy = false;
let cacheMissing = 0;
let cacheEnriching = false;
let cacheProgress = null;
let debugEntries = [];
const debugKey = "debugLog:v1";
let historyEntries = [];
const historyKey = "unfollowHistory:v1";
let historyDisplayLimit = 200;
let currentStatus = null;

function logReviewIssue(level, message, stack = "") {
  try {
    void chrome.runtime.sendMessage({ type: "DEBUG_LOG", level, source: "Review tab",
      message: String(message), context: activeView, stack }).catch(() => {});
  } catch { /* The debug service may be unavailable while the extension reloads. */ }
}

function settingsFromForm() {
  return XMassSettings.readForm();
}

function updateBioFields(running = false) {
  const noBio = $("bioMode").value === "none";
  for (const id of ["bioInclude", "bioExclude"]) {
    if (noBio) $(id).value = "";
    $(id).disabled = running || noBio;
  }
}

function updateFilterBadges() {
  const settings = settingsFromForm();
  const groups = [
    ["identityBadge", Number(Boolean(settings.include)) + Number(Boolean(settings.exclude))],
    ["bioBadge", Number(settings.bioMode !== "any") + Number(Boolean(settings.bioInclude)) + Number(Boolean(settings.bioExclude))],
    ["audienceBadge", [settings.followersMin, settings.followersMax, settings.followingMin, settings.followingMax].filter((value) => value !== null).length],
    ["keepBadge", Number(settings.skipVerified) + Number(settings.skipFollowers)]
  ];
  for (const [badgeId, count] of groups) {
    $(badgeId).hidden = count === 0;
    $(badgeId).textContent = `${count} active`;
  }
}

function showNotice(message, error = false, level = "error") {
  const changed = $("pageNotice").textContent !== message || $("pageNotice").classList.contains("error") !== error;
  $("pageNotice").textContent = message;
  $("pageNotice").classList.toggle("error", error);
  if (error && changed && level) logReviewIssue(level, message);
}

function showView(view) {
  activeView = view;
  for (const [name, tab, panel] of [["scan", "scanTab", "scanPanel"], ["cache", "cacheTab", "cachePanel"],
    ["history", "historyTab", "historyPanel"], ["debug", "debugTab", "debugPanel"], ["config", "configTab", "configPanel"]]) {
    const selected = name === view;
    $(tab).setAttribute("aria-selected", String(selected));
    $(tab).tabIndex = selected ? 0 : -1;
    $(panel).hidden = !selected;
  }
  if (view === "config") { showNotice(""); if (tabId !== null) void refresh(); }
  else if (view === "cache") void refreshCache();
  else if (view === "history") {
    if (tabId === null) showNotice("");
    void refreshHistory();
  }
  else if (view === "debug") {
    if (tabId === null) showNotice("");
    void refreshDebug();
  } else if (tabId !== null) void refresh();
  else showNotice("Open an X Following page, then click the extension button from that tab.", true, null);
}

function renderHistory() {
  const query = $("historySearch").value.trim().toLocaleLowerCase().replace(/^@/, "");
  const filtered = historyEntries.filter((entry) =>
    `${entry.name} ${entry.handle} ${entry.owner} ${entry.bio || ""}`.toLocaleLowerCase().includes(query));
  const visible = filtered.slice(0, historyDisplayLimit);
  const list = $("historyList");
  const scrollTop = list.scrollTop;
  list.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement("div");
    empty.className = "history-empty";
    empty.textContent = historyEntries.length ? "No unfollows match this search." :
      "No saved unfollows yet. Actions made before history recording was active cannot be recovered.";
    list.append(empty);
  }
  for (const entry of visible) {
    const row = document.createElement("article");
    row.className = "history-item";
    const avatar = document.createElement("span");
    avatar.className = "profile-avatar";
    const fallback = document.createElement("span");
    fallback.className = "avatar-fallback";
    fallback.textContent = (entry.name || entry.handle).charAt(0).toLocaleUpperCase();
    avatar.append(fallback);
    if (safeAvatarUrl(entry.avatarUrl)) {
      const image = document.createElement("img");
      image.src = entry.avatarUrl;
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", () => image.remove(), { once: true });
      avatar.append(image);
    }
    const copy = document.createElement("div");
    copy.className = "history-copy";
    const name = document.createElement("strong");
    name.textContent = entry.name || entry.handle;
    const link = document.createElement("a");
    link.href = `https://x.com/${entry.handle}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = `@${entry.handle}`;
    const bio = document.createElement("p");
    bio.className = "history-bio";
    bio.textContent = entry.bio || (entry.bioChecked ? "No bio shown" : "Bio not available");
    const source = document.createElement("span");
    source.className = "history-source";
    source.textContent = `Unfollowed from @${entry.owner}`;
    copy.append(name, link, bio, source);
    const time = document.createElement("time");
    time.dateTime = entry.time || "";
    time.textContent = entry.time && !Number.isNaN(Date.parse(entry.time)) ? new Date(entry.time).toLocaleString() : "Unknown time";
    row.append(avatar, copy, time);
    list.append(row);
  }
  list.scrollTop = scrollTop;
  $("historySummary").textContent = `${historyEntries.length} confirmed unfollow${historyEntries.length === 1 ? "" : "s"} saved on this device.`;
  $("historyListNote").textContent = filtered.length > visible.length ? `Showing ${visible.length} of ${filtered.length} matches.` : "";
  $("showMoreHistoryButton").hidden = filtered.length <= visible.length;
  $("clearHistoryButton").disabled = historyEntries.length === 0;
}

async function refreshHistory() {
  try {
    const result = await chrome.runtime.sendMessage({ type: "GET_UNFOLLOW_HISTORY" });
    if (!Array.isArray(result?.entries)) throw new Error(result?.error || "History store did not return entries.");
    historyEntries = result.entries;
    renderHistory();
  } catch (error) {
    showNotice(`Could not read unfollow history: ${error.message}`, true);
  }
}

function renderDebug() {
  const level = $("debugLevel").value;
  const visible = debugEntries.filter((entry) => level === "all" || entry.level === level);
  const list = $("debugList");
  const scrollTop = list.scrollTop;
  list.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement("div");
    empty.className = "debug-empty";
    empty.textContent = debugEntries.length ? "No entries match this filter." : "No errors or warnings recorded yet.";
    list.append(empty);
  }
  for (const entry of visible) {
    const row = document.createElement("article");
    row.className = `debug-item ${entry.level === "warning" ? "warning" : "error"}`;
    const top = document.createElement("div");
    top.className = "debug-item-top";
    const badge = document.createElement("span");
    badge.className = "debug-level";
    badge.textContent = entry.level === "warning" ? "Warning" : "Error";
    const source = document.createElement("strong");
    source.textContent = entry.source || "Extension";
    const time = document.createElement("time");
    time.dateTime = entry.time || "";
    time.textContent = entry.time && !Number.isNaN(Date.parse(entry.time)) ? new Date(entry.time).toLocaleString() : "Unknown time";
    top.append(badge, source, time);
    const message = document.createElement("p");
    message.className = "debug-message";
    message.textContent = entry.message || "Unknown issue";
    row.append(top, message);
    if (entry.context || entry.count > 1) {
      const meta = document.createElement("p");
      meta.className = "debug-meta";
      meta.textContent = [entry.context, entry.count > 1 ? `Repeated ${entry.count} times` : ""].filter(Boolean).join(" · ");
      row.append(meta);
    }
    if (entry.stack) {
      const details = document.createElement("details");
      details.className = "debug-stack";
      const summary = document.createElement("summary");
      summary.textContent = "Technical details";
      const code = document.createElement("pre");
      code.textContent = entry.stack;
      details.append(summary, code);
      row.append(details);
    }
    list.append(row);
  }
  list.scrollTop = scrollTop;
  const errors = debugEntries.filter((entry) => entry.level !== "warning").length;
  const warnings = debugEntries.length - errors;
  $("debugSummary").textContent = `${errors} error${errors === 1 ? "" : "s"} · ${warnings} warning${warnings === 1 ? "" : "s"} saved on this device.`;
  $("clearDebugButton").disabled = debugEntries.length === 0;
}

async function refreshDebug() {
  try {
    const saved = await chrome.storage.local.get(debugKey);
    debugEntries = Array.isArray(saved[debugKey]) ? saved[debugKey] : [];
    renderDebug();
  } catch (error) {
    showNotice(`Could not read debug log: ${error.message}`, true);
  }
}

function renderCache() {
  const query = $("cacheSearch").value.trim().toLowerCase().replace(/^@/, "");
  const filtered = cacheEntries.filter((profile) =>
    `${profile.handle} ${profile.name} ${profile.bio}`.toLocaleLowerCase().includes(query)).reverse();
  const visible = filtered.slice(0, 500);
  const list = $("cacheList");
  const scrollTop = list.scrollTop;
  list.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement("div");
    empty.className = "cache-empty";
    empty.textContent = cacheEntries.length ? "No cached profiles match this search." : "No profiles cached for this Following account.";
    list.append(empty);
  }
  for (const profile of visible) {
    const row = document.createElement("div");
    row.className = "cache-item";
    const avatar = document.createElement("span");
    avatar.className = "profile-avatar";
    const fallback = document.createElement("span");
    fallback.className = "avatar-fallback";
    fallback.textContent = (profile.name || profile.handle).charAt(0).toLocaleUpperCase();
    avatar.append(fallback);
    if (safeAvatarUrl(profile.avatarUrl)) {
      const image = document.createElement("img");
      image.src = profile.avatarUrl;
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", () => image.remove(), { once: true });
      avatar.append(image);
    }
    const copy = document.createElement("div");
    copy.className = "cache-copy";
    const name = document.createElement("strong");
    name.textContent = profile.name || profile.handle;
    const link = document.createElement("a");
    link.href = `https://x.com/${profile.handle}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = `@${profile.handle}`;
    const bio = document.createElement("p");
    bio.className = "cache-bio";
    bio.textContent = profile.bio || (profile.bioChecked ? "No bio shown" : "Bio not loaded");
    const counts = document.createElement("div");
    counts.className = "cache-counts";
    const countText = (label, count) => label || (count == null ? "—" : count.toLocaleString());
    const followers = document.createElement("span");
    followers.textContent = `${countText(profile.followersLabel, profile.followersCount)} followers`;
    const following = document.createElement("span");
    following.textContent = `${countText(profile.followingLabel, profile.followingCount)} following`;
    counts.append(followers, following);
    copy.append(name, link, bio, counts);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.handle = profile.handle;
    remove.textContent = "Remove";
    remove.disabled = cacheBusy;
    row.append(avatar, copy, remove);
    list.append(row);
  }
  list.scrollTop = scrollTop;
  $("cacheTitle").textContent = cacheOwner ? `Scan history for @${cacheOwner}` : "Scan history";
  $("cacheSummary").textContent = `${cacheEntries.length} cached profile${cacheEntries.length === 1 ? "" : "s"}. New scans skip these profiles.`;
  $("cacheProgress").textContent = cacheEnriching ? `Loading details: ${cacheProgress?.done || 0} of ${cacheProgress?.total || cacheMissing}. Keep the X tab open.` :
    cacheMissing ? `${cacheMissing} profile${cacheMissing === 1 ? "" : "s"} need details. Use Load missing details to update them.` : "";
  $("cacheListNote").textContent = filtered.length > visible.length ? `Showing ${visible.length} of ${filtered.length} matches. Search to narrow the list.` : "";
  $("clearCacheButton").disabled = cacheBusy || cacheEntries.length === 0;
  $("loadCacheDetailsButton").disabled = cacheBusy || cacheMissing === 0;
  $("stopCacheDetailsButton").hidden = !cacheEnriching;
}

function safeAvatarUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "twimg.com" || url.hostname.endsWith(".twimg.com"));
  } catch { return false; }
}

async function refreshCache() {
  if (tabId === null) {
    $("cacheSummary").textContent = "Open this extension from an X Following page to manage its cache.";
    return;
  }
  try {
    const result = await send("GET_CACHE");
    if (result.error) throw new Error(result.error);
    cacheEntries = result.cache.entries;
    cacheOwner = result.cache.owner;
    cacheBusy = result.cache.busy;
    cacheMissing = result.cache.missing;
    cacheEnriching = result.cache.enriching;
    cacheProgress = result.cache.progress;
    showNotice("");
    renderCache();
  } catch (error) {
    showNotice(error.message, true);
  }
}

async function send(type, payload = {}) {
  if (tabId === null) throw new Error("Open an X Following page first.");
  return chrome.tabs.sendMessage(tabId, { type, ...payload });
}

function renderProfiles(scan) {
  if (renderedVersion === scan.version) return;
  renderedVersion = scan.version;
  const list = $("profileList");
  const scrollTop = list.scrollTop;
  list.replaceChildren();
  for (const profile of scan.profiles) {
    const row = document.createElement("label");
    row.className = "profile-row";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = profile.selected;
    checkbox.dataset.handle = profile.handle;
    const avatar = document.createElement("span");
    avatar.className = "profile-avatar";
    const fallback = document.createElement("span");
    fallback.className = "avatar-fallback";
    fallback.textContent = (profile.name || profile.handle).charAt(0).toLocaleUpperCase();
    avatar.append(fallback);
    if (profile.avatarUrl) {
      const image = document.createElement("img");
      image.src = profile.avatarUrl;
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", () => image.remove(), { once: true });
      avatar.append(image);
    }
    const text = document.createElement("span");
    text.className = "profile-copy";
    const name = document.createElement("strong");
    name.textContent = profile.name;
    const detail = document.createElement("small");
    detail.textContent = `@${profile.handle}${profile.verified ? " · Verified" : ""}${profile.followsYou ? " · Follows you" : ""}`;
    const bio = document.createElement("span");
    bio.className = "profile-bio";
    bio.textContent = profile.bio || (profile.bioChecked ? "No bio shown" : "Bio not loaded");
    text.append(name, detail, bio);
    if (profile.followersLabel || profile.followingLabel) {
      const counts = document.createElement("small");
      counts.className = "profile-counts";
      counts.textContent = [profile.followersLabel && `${profile.followersLabel} followers`,
        profile.followingLabel && `${profile.followingLabel} following`].filter(Boolean).join(" · ");
      text.append(counts);
    }
    row.append(checkbox, avatar, text);
    list.append(row);
  }
  list.scrollTop = scrollTop;
}

function render(result) {
  const { status, scan } = result;
  const historyReady = result.capabilities?.unfollowHistory === 1;
  const bioReaderReady = result.capabilities?.bioReadVersion === 2;
  const timingReady = result.capabilities?.randomInterval === 1 && result.capabilities?.configurableTiming === 1;
  const longBreakReady = result.capabilities?.longBreak === 1;
  const newScanReady = result.capabilities?.scanNewOnly === 1;
  const pauseReady = result.capabilities?.pauseResume === 1;
  const structuralReady = result.capabilities?.structuralCells === 1;
  currentStatus = status;
  const paused = status.phase === "paused";
  const pausing = status.phase === "pausing";
  const running = ["scanning", "unfollowing", "enriching", "pausing", "stopping"].includes(status.phase);
  const locked = running || paused;
  $("scanButton").hidden = locked;
  $("startButton").hidden = running;
  $("stopButton").hidden = !locked;
  $("stopButton").disabled = pausing || status.phase === "stopping";
  $("stopButton").textContent = paused ? "End run" :
    ["unfollowing", "pausing"].includes(status.phase) ? "Pause unfollow" :
    status.phase === "enriching" ? "Stop loading" : "Stop scan";
  for (const id of fields) $(id).disabled = locked && !$(id).closest("#configPanel");
  updateBioFields(locked);
  $("scanButton").disabled = locked || tabId === null || !bioReaderReady || !timingReady || !longBreakReady || !newScanReady || !pauseReady || !structuralReady;
  const reviewReady = scan.valid && scan.complete;
  $("review").hidden = !reviewReady;
  if (reviewReady) {
    renderProfiles(scan);
    for (const checkbox of $("profileList").querySelectorAll('input[type="checkbox"]')) checkbox.disabled = locked;
    $("selectAll").disabled = locked;
    $("selectNone").disabled = locked;
    const selected = scan.profiles.filter((p) => p.selected).length;
    $("selectedCount").textContent = paused ? `${status.unfollowed} of ${status.target} unfollowed` :
      `${selected} of ${scan.profiles.length} selected`;
    $("startButton").textContent = paused ? "Resume unfollow" : "Unfollow selected profiles";
    $("startButton").disabled = running || status.phase === "done" ||
      (paused ? status.unfollowed >= status.target : selected === 0) ||
      !historyReady || !bioReaderReady || !timingReady || !longBreakReady || !newScanReady || !pauseReady || !structuralReady;
  } else {
    renderedVersion = -1;
    $("startButton").disabled = true;
  }
  const scanCounts = `${status.scanned} new checked${status.skippedCached ? `; ${status.skippedCached} cached skipped` : ""}${status.unavailableCounts ? `; ${status.unavailableCounts} counts unavailable` : ""}`;
  $("preview").textContent = !scan.valid ? "Scan the page to see matching profiles." :
    scan.complete && scan.profiles.length === 0 ? `${status.scanned ? "No new profiles matched these filters" : "No new profiles found"} (${scanCounts}).` :
    scan.complete ? `${scan.profiles.length} matching profiles found (${scanCounts}). Review the list below.` :
    `${scan.profiles.length} matching profiles found so far (${scanCounts}).`;
  $("progress").textContent = !timingReady ? "Refresh the X Following tab to load automatic intervals, then scan again." :
    !longBreakReady ? "Refresh the X Following tab to load the 15-minute breaks, then scan again." :
    !pauseReady ? "Refresh the X Following tab to enable pause and resume." :
    !bioReaderReady ? "Refresh the X Following tab to load the updated bio reader, then scan again." :
    !newScanReady ? "Refresh the X Following tab to scan only new profiles." :
    !structuralReady ? "Refresh the X Following tab to load updated profile detection." :
    !historyReady ? "Refresh the X Following tab, then scan again to enable unfollow history." :
    !scan.valid && status.phase === "ready" ? "Filters changed. Scan again." :
    ["unfollowing", "pausing", "paused", "stopping", "done"].includes(status.phase) ?
    `${status.message} Unfollowed ${status.unfollowed} of ${status.target}.` : status.message;
}

async function refresh() {
  try {
    const result = await send("GET_STATUS", { settings: settingsFromForm() });
    showNotice("");
    render(result);
  } catch {
    showNotice("Cannot connect to the linked X tab. Check that it is still open on a Following page, then refresh it if needed.", true);
    $("preview").textContent = "No Following page connected.";
    $("scanButton").disabled = true;
    $("startButton").disabled = true;
    $("stopButton").hidden = true;
  }
}

async function init() {
  const saved = await chrome.storage.local.get("settings");
  XMassSettings.applyForm(saved.settings);
  updateBioFields();
  updateFilterBadges();
  for (const id of ["identityGroup", "bioGroup", "audienceGroup", "keepGroup"]) $(id).open = false;
  const requestedTabId = Number(new URLSearchParams(location.search).get("tabId"));
  let resolvedTabId = Number.isSafeInteger(requestedTabId) && requestedTabId > 0 ? requestedTabId : null;
  if (resolvedTabId === null) {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab?.id) continue;
      try {
        const res = await chrome.tabs.sendMessage(tab.id, { type: "GET_STATUS", settings: {} });
        if (res?.isFollowing) { resolvedTabId = tab.id; break; }
      } catch { /* Ignore tabs without the Following page content script. */ }
    }
  }
  if (resolvedTabId !== null) {
    tabId = resolvedTabId;
    $("scanButton").disabled = false;
    $("xTabButton").disabled = false;
    await refresh();
    polling = setInterval(() => {
      if (activeView === "scan" || activeView === "config") void refresh();
      else if (cacheBusy) void refreshCache();
    }, 1000);
  } else {
    showNotice("Open an X Following page, then click the extension button from that tab.", true, null);
    $("scanButton").disabled = true;
  }
}

const views = [["scanTab", "scan"], ["cacheTab", "cache"], ["historyTab", "history"], ["debugTab", "debug"], ["configTab", "config"]];
for (const [id, view] of views) {
  $(id).addEventListener("click", () => showView(view));
  $(id).addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = views.findIndex(([, name]) => name === view);
    const next = views[(index + (event.key === "ArrowRight" ? 1 : views.length - 1)) % views.length][1];
    showView(next);
    $(`${next}Tab`).focus();
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.settings && JSON.stringify(settingsFromForm()) !== JSON.stringify(changes.settings.newValue)) {
    XMassSettings.applyForm(changes.settings.newValue);
    updateBioFields($("scanLimit").disabled);
    updateFilterBadges();
    if ((activeView === "scan" || activeView === "config") && tabId !== null) void refresh();
  }
  if (changes[debugKey]) {
    debugEntries = Array.isArray(changes[debugKey].newValue) ? changes[debugKey].newValue : [];
    if (activeView === "debug") renderDebug();
  }
  if (changes[historyKey]) {
    historyEntries = Array.isArray(changes[historyKey].newValue) ? changes[historyKey].newValue : [];
    if (activeView === "history") renderHistory();
  }
});

$("historySearch").addEventListener("input", () => { historyDisplayLimit = 200; renderHistory(); });
$("refreshHistoryButton").addEventListener("click", refreshHistory);
$("showMoreHistoryButton").addEventListener("click", () => { historyDisplayLimit += 200; renderHistory(); });
$("clearHistoryButton").addEventListener("click", async () => {
  if (!historyEntries.length || !confirm(`Clear ${historyEntries.length} saved unfollow records?`)) return;
  try {
    const result = await chrome.runtime.sendMessage({ type: "CLEAR_UNFOLLOW_HISTORY" });
    if (!result?.ok) throw new Error(result?.error || "Could not clear unfollow history.");
    historyEntries = [];
    renderHistory();
    showNotice("Unfollow history cleared.");
  } catch (error) {
    showNotice(error.message, true);
  }
});

$("debugLevel").addEventListener("change", renderDebug);
$("refreshDebugButton").addEventListener("click", refreshDebug);
$("clearDebugButton").addEventListener("click", async () => {
  if (!debugEntries.length || !confirm(`Clear ${debugEntries.length} saved debug entries?`)) return;
  try {
    const result = await chrome.runtime.sendMessage({ type: "CLEAR_DEBUG" });
    if (result?.error) throw new Error(result.error);
    debugEntries = [];
    renderDebug();
    showNotice("Debug log cleared.");
  } catch (error) {
    showNotice(error.message, true);
  }
});

$("cacheSearch").addEventListener("input", renderCache);
$("refreshCacheButton").addEventListener("click", refreshCache);

$("loadCacheDetailsButton").addEventListener("click", async () => {
  try {
    const result = await send("ENRICH_CACHE");
    if (result.error) throw new Error(result.error);
    showNotice("");
    await refreshCache();
  } catch (error) {
    showNotice(error.message, true);
  }
});

$("stopCacheDetailsButton").addEventListener("click", async () => {
  try {
    const result = await send("STOP", { settings: settingsFromForm() });
    if (result.error) throw new Error(result.error);
    await refreshCache();
  } catch (error) {
    showNotice(error.message, true);
  }
});

$("cacheList").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-handle]");
  if (!button) return;
  try {
    button.disabled = true;
    const result = await send("REMOVE_CACHED", { handle: button.dataset.handle });
    if (result.error) throw new Error(result.error);
    cacheEntries = result.cache.entries;
    cacheBusy = result.cache.busy;
    cacheMissing = result.cache.missing;
    cacheEnriching = result.cache.enriching;
    cacheProgress = result.cache.progress;
    renderCache();
    showNotice(`Removed @${button.dataset.handle} from scan history.`);
  } catch (error) {
    showNotice(error.message, true);
    void refreshCache();
  }
});

$("xTabButton").addEventListener("click", async () => {
  try {
    await chrome.tabs.update(tabId, { active: true });
  } catch {
    showNotice("The linked X tab is no longer open.", true);
  }
});

async function saveSettings() {
  updateBioFields();
  updateFilterBadges();
  $("configStatus").textContent = "Changes not saved.";
  if (!$("settingsForm").checkValidity()) return;
  const settings = settingsFromForm();
  const error = countRangeError(settings);
  if (error) { $("configStatus").textContent = error; showNotice(error, true, "warning"); return; }
  try {
    await chrome.storage.local.set({ settings });
    $("configStatus").textContent = ["scanning", "unfollowing", "enriching", "pausing", "paused", "stopping"].includes(currentStatus?.phase)
      ? "Saved for the next run. The current run keeps its original settings."
      : "All settings saved.";
    showNotice("");
    if (tabId !== null) await refresh();
  } catch (error) { showNotice(`Could not save settings: ${error.message}`, true); }
}
$("settingsForm").addEventListener("input", saveSettings);
$("configPanel").addEventListener("input", saveSettings);
$("configPanel").addEventListener("invalid", (event) => {
  $("configStatus").textContent = event.target.validationMessage;
}, true);

$("settingsForm").addEventListener("invalid", (event) => {
  const group = event.target.closest(".filter-group");
  if (group) group.open = true;
}, true);

$("scanButton").addEventListener("click", async () => {
  const settings = settingsFromForm();
  if (!$("settingsForm").checkValidity()) {
    showView("config");
    $("settingsForm").reportValidity();
    return;
  }
  const rangeError = countRangeError(settings);
  if (rangeError) { $("audienceGroup").open = true; showNotice(rangeError, true, "warning"); return; }
  try {
    await chrome.storage.local.set({ settings });
    const result = await send("SCAN", { settings });
    if (result.error) throw new Error(result.error);
    showNotice("");
    render(result);
  } catch (error) {
    showNotice(error.message, true);
  }
});

$("clearCacheButton").addEventListener("click", async () => {
  if (!cacheEntries.length || !confirm(`Clear ${cacheEntries.length} cached profiles for @${cacheOwner}?`)) return;
  try {
    const result = await send("CLEAR_CACHE", { settings: settingsFromForm() });
    if (result.error) throw new Error(result.error);
    cacheEntries = [];
    cacheMissing = 0;
    renderCache();
    showNotice(`Cleared scan history for @${cacheOwner}.`);
  } catch (error) {
    showNotice(error.message, true);
  }
});

$("profileList").addEventListener("change", async (event) => {
  const checkbox = event.target;
  if (checkbox.type !== "checkbox") return;
  try {
    const result = await send("SELECT", {
      settings: settingsFromForm(), handle: checkbox.dataset.handle, selected: checkbox.checked
    });
    if (result.error) throw new Error(result.error);
    render(result);
  } catch (error) {
    showNotice(error.message, true);
    refresh();
  }
});

for (const [id, mode] of [["selectAll", "all"], ["selectNone", "none"]]) {
  $(id).addEventListener("click", async () => {
    try {
      const result = await send("SELECT", { settings: settingsFromForm(), mode });
      if (result.error) throw new Error(result.error);
      render(result);
    } catch (error) {
      showNotice(error.message, true);
    }
  });
}

$("settingsForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (currentStatus?.phase === "paused") {
    try {
      await chrome.tabs.update(tabId, { active: true });
      const result = await send("RESUME", { settings: settingsFromForm() });
      if (result.error) throw new Error(result.error);
      showNotice("");
      render(result);
    } catch (error) { showNotice(error.message, true); }
    return;
  }
  const settings = settingsFromForm();
  if (!Number.isInteger(settings.scanLimit) || settings.scanLimit < 1 || settings.scanLimit > 500) {
    showNotice("Choose a scan limit of 1–500 profiles.", true, "warning");
    return;
  }
  const rangeError = countRangeError(settings);
  if (rangeError) { $("audienceGroup").open = true; showNotice(rangeError, true, "warning"); return; }
  const selected = Number.parseInt($("selectedCount").textContent, 10);
  if (!selected || !confirm(`Unfollow your ${selected} selected profiles?`)) return;
  try {
    await chrome.storage.local.set({ settings });
    const linked = await send("GET_STATUS", { settings });
    if (linked.capabilities?.configurableTiming !== 1) throw new Error("Refresh the X Following tab to load configurable timing, then scan again.");
    if (linked.capabilities?.randomInterval !== 1) throw new Error("Refresh the X Following tab to load automatic intervals, then scan again.");
    if (linked.capabilities?.longBreak !== 1) throw new Error("Refresh the X Following tab to load the 15-minute breaks, then scan again.");
    if (linked.capabilities?.pauseResume !== 1) throw new Error("Refresh the X Following tab to enable pause and resume, then scan again.");
    if (linked.capabilities?.bioReadVersion !== 2) throw new Error("Refresh the X Following tab, then scan again to load bios correctly.");
    if (linked.capabilities?.scanNewOnly !== 1) throw new Error("Refresh the X Following tab, then scan again to include only new profiles.");
    if (linked.capabilities?.structuralCells !== 1) throw new Error("Refresh the X Following tab, then scan again with updated profile detection.");
    if (linked.capabilities?.unfollowHistory !== 1) throw new Error("Refresh the X Following tab, then scan again before unfollowing.");
    await chrome.tabs.update(tabId, { active: true });
    const result = await send("START", { settings });
    if (result.error) throw new Error(result.error);
    showNotice("");
    render(result);
  } catch (error) {
    showNotice(error.message, true);
  }
});

$("stopButton").addEventListener("click", async () => {
  if (currentStatus?.phase === "paused" && !confirm("End this run? Remaining profiles will not be unfollowed.")) return;
  try {
    const type = currentStatus?.phase === "unfollowing" ? "PAUSE" : "STOP";
    const result = await send(type, { settings: settingsFromForm() });
    if (result.error) throw new Error(result.error);
    render(result);
  } catch (error) {
    showNotice(error.message, true);
  }
});

window.addEventListener("error", (event) => {
  logReviewIssue("error", event.message || "Unexpected review tab error.", event.error?.stack || "");
});
window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  logReviewIssue("error", reason?.message || String(reason), reason?.stack || "");
});
window.addEventListener("unload", () => clearInterval(polling));
init().catch((error) => showNotice(error.message, true));
