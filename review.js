const $ = (id) => document.getElementById(id);
const fields = ["scanLimit", "delay", "include", "exclude", "bioMode", "bioInclude", "bioExclude", "followersMin", "followersMax", "followingMin", "followingMax", "skipVerified", "skipFollowers"];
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

function logReviewIssue(level, message, stack = "") {
  try {
    void chrome.runtime.sendMessage({ type: "DEBUG_LOG", level, source: "Review tab",
      message: String(message), context: activeView, stack }).catch(() => {});
  } catch { /* The debug service may be unavailable while the extension reloads. */ }
}

function settingsFromForm() {
  const optionalCount = (id) => $(id).value === "" ? null : Number($(id).value);
  return {
    scanLimit: Number($("scanLimit").value),
    delay: Number($("delay").value),
    include: $("include").value.trim(),
    exclude: $("exclude").value.trim(),
    bioMode: $("bioMode").value,
    bioInclude: $("bioMode").value === "none" ? "" : $("bioInclude").value.trim(),
    bioExclude: $("bioMode").value === "none" ? "" : $("bioExclude").value.trim(),
    followersMin: optionalCount("followersMin"),
    followersMax: optionalCount("followersMax"),
    followingMin: optionalCount("followingMin"),
    followingMax: optionalCount("followingMax"),
    skipVerified: $("skipVerified").checked,
    skipFollowers: $("skipFollowers").checked
  };
}

function countRangeError(settings) {
  for (const value of [settings.followersMin, settings.followersMax, settings.followingMin, settings.followingMax]) {
    if (value !== null && (!Number.isSafeInteger(value) || value < 0)) return "Enter whole, nonnegative follower and following counts.";
  }
  if (settings.followersMin !== null && settings.followersMax !== null && settings.followersMin > settings.followersMax) return "Followers: minimum exceeds maximum.";
  if (settings.followingMin !== null && settings.followingMax !== null && settings.followingMin > settings.followingMax) return "Following: minimum exceeds maximum.";
  return "";
}

function updateBioFields(running = false) {
  const noBio = $("bioMode").value === "none";
  for (const id of ["bioInclude", "bioExclude"]) {
    if (noBio) $(id).value = "";
    $(id).disabled = running || noBio;
  }
}

function updateFilterBadges(openActive = false) {
  const settings = settingsFromForm();
  const groups = [
    ["identityGroup", "identityBadge", Number(Boolean(settings.include)) + Number(Boolean(settings.exclude))],
    ["bioGroup", "bioBadge", Number(settings.bioMode !== "any") + Number(Boolean(settings.bioInclude)) + Number(Boolean(settings.bioExclude))],
    ["audienceGroup", "audienceBadge", [settings.followersMin, settings.followersMax, settings.followingMin, settings.followingMax].filter((value) => value !== null).length],
    ["keepGroup", "keepBadge", Number(settings.skipVerified) + Number(settings.skipFollowers)]
  ];
  for (const [groupId, badgeId, count] of groups) {
    $(badgeId).hidden = count === 0;
    $(badgeId).textContent = `${count} active`;
    if (openActive && count) $(groupId).open = true;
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
  for (const [name, tab, panel] of [["scan", "scanTab", "scanPanel"], ["cache", "cacheTab", "cachePanel"], ["debug", "debugTab", "debugPanel"]]) {
    const selected = name === view;
    $(tab).setAttribute("aria-selected", String(selected));
    $(tab).tabIndex = selected ? 0 : -1;
    $(panel).hidden = !selected;
  }
  if (view === "cache") void refreshCache();
  else if (view === "debug") {
    if (tabId === null) showNotice("");
    void refreshDebug();
  } else if (tabId !== null) void refresh();
  else showNotice("Open an X Following page, then click the extension button from that tab.", true, null);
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
  $("cacheSummary").textContent = `${cacheEntries.length} cached profile${cacheEntries.length === 1 ? "" : "s"}. New scans reuse their saved details.`;
  $("cacheProgress").textContent = cacheEnriching ? `Loading details: ${cacheProgress?.done || 0} of ${cacheProgress?.total || cacheMissing}. Keep the X tab open.` :
    cacheMissing ? `${cacheMissing} profile${cacheMissing === 1 ? "" : "s"} need details. Load details or scan again to check bios shown on the Following page.` : "";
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
  const running = status.phase === "scanning" || status.phase === "unfollowing" || status.phase === "enriching";
  $("scanButton").hidden = running;
  $("startButton").hidden = running;
  $("stopButton").hidden = !running;
  for (const id of fields) $(id).disabled = running;
  updateBioFields(running);
  $("scanButton").disabled = tabId === null;
  const reviewReady = scan.valid && scan.complete;
  $("review").hidden = !reviewReady;
  if (reviewReady) {
    renderProfiles(scan);
    const selected = scan.profiles.filter((p) => p.selected).length;
    $("selectedCount").textContent = `${selected} of ${scan.profiles.length} selected`;
    $("startButton").disabled = running || status.phase === "done" || selected === 0;
  } else {
    renderedVersion = -1;
    $("startButton").disabled = true;
  }
  const scanCounts = `${status.scanned} new checked${status.reused ? `; ${status.reused} cached reused` : ""}${status.unavailableCounts ? `; ${status.unavailableCounts} counts unavailable` : ""}`;
  $("preview").textContent = !scan.valid ? "Scan the page to see matching profiles." :
    scan.complete && scan.profiles.length === 0 ? `No profiles matched these filters (${scanCounts}).` :
    scan.complete ? `${scan.profiles.length} matching profiles found (${scanCounts}). Review the list below.` :
    `${scan.profiles.length} matching profiles found so far (${scanCounts}).`;
  $("progress").textContent = !scan.valid && status.phase === "ready" ? "Filters changed. Scan again." :
    status.phase === "unfollowing" || status.phase === "done" ?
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
  if (saved.settings) {
    if (saved.settings.scanLimit === undefined && saved.settings.limit !== undefined) {
      saved.settings.scanLimit = saved.settings.limit;
    }
    for (const id of fields) {
      if (saved.settings[id] === undefined) continue;
      if ($(id).type === "checkbox") $(id).checked = saved.settings[id];
      else $(id).value = saved.settings[id] === null ? "" : saved.settings[id];
    }
  }
  updateBioFields();
  updateFilterBadges(true);
  const requestedTabId = Number(new URLSearchParams(location.search).get("tabId"));
  if (Number.isSafeInteger(requestedTabId) && requestedTabId > 0) {
    tabId = requestedTabId;
    $("scanButton").disabled = false;
    $("xTabButton").disabled = false;
    await refresh();
    polling = setInterval(() => {
      if (activeView === "scan") void refresh();
      else if (cacheBusy) void refreshCache();
    }, 1000);
  } else {
    showNotice("Open an X Following page, then click the extension button from that tab.", true, null);
    $("scanButton").disabled = true;
  }
}

const views = [["scanTab", "scan"], ["cacheTab", "cache"], ["debugTab", "debug"]];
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
  if (area !== "local" || !changes[debugKey]) return;
  debugEntries = Array.isArray(changes[debugKey].newValue) ? changes[debugKey].newValue : [];
  if (activeView === "debug") renderDebug();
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

$("settingsForm").addEventListener("input", async () => {
  updateBioFields();
  updateFilterBadges();
  if (!$("settingsForm").checkValidity()) return;
  await chrome.storage.local.set({ settings: settingsFromForm() });
  if (tabId !== null) refresh();
});

$("settingsForm").addEventListener("invalid", (event) => {
  const group = event.target.closest(".filter-group");
  if (group) group.open = true;
}, true);

$("scanButton").addEventListener("click", async () => {
  const settings = settingsFromForm();
  if (!$("settingsForm").checkValidity()) {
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
  const settings = settingsFromForm();
  if (!Number.isInteger(settings.scanLimit) || settings.scanLimit < 1 || settings.scanLimit > 500 ||
      !Number.isInteger(settings.delay) || settings.delay < 2 || settings.delay > 60) {
    showNotice("Choose a scan limit of 1–500 profiles and a pause of 2–60 seconds.", true, "warning");
    return;
  }
  const rangeError = countRangeError(settings);
  if (rangeError) { $("audienceGroup").open = true; showNotice(rangeError, true, "warning"); return; }
  const selected = Number.parseInt($("selectedCount").textContent, 10);
  if (!selected || !confirm(`Unfollow your ${selected} selected profiles?`)) return;
  try {
    await chrome.storage.local.set({ settings });
    const result = await send("START", { settings });
    if (result.error) throw new Error(result.error);
    showNotice("");
    render(result);
  } catch (error) {
    showNotice(error.message, true);
  }
});

$("stopButton").addEventListener("click", async () => {
  try {
    render(await send("STOP", { settings: settingsFromForm() }));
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
