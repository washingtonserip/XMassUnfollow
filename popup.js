const $ = (id) => document.getElementById(id);
const followingUrl = /^https:\/\/(www\.)?x\.com\/[A-Za-z0-9_]{1,15}\/following\/?(?:[?#]|$)/i;
let tabId = null;
let polling = null;
let renderedVersion = -1;
let confirmationOpen = false;
let currentScan = null;
let currentStatus = null;

function showNotice(message) {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}

function updateBioFields(running = false) {
  const noBio = $("bioMode").value === "none";
  for (const id of ["bioInclude", "bioExclude"]) {
    if (noBio) $(id).value = "";
    $(id).disabled = running || noBio;
  }
}

function updateBadges() {
  const settings = XMassSettings.readForm();
  const badges = [
    ["identityBadge", Number(Boolean(settings.include)) + Number(Boolean(settings.exclude))],
    ["bioBadge", Number(settings.bioMode !== "any") + Number(Boolean(settings.bioInclude)) + Number(Boolean(settings.bioExclude))],
    ["audienceBadge", [settings.followersMin, settings.followersMax, settings.followingMin, settings.followingMax].filter((value) => value !== null).length],
    ["keepBadge", Number(settings.skipVerified) + Number(settings.skipFollowers)]
  ];
  for (const [id, count] of badges) {
    $(id).hidden = count === 0;
    $(id).textContent = `${count} active`;
  }
}

function safeAvatarUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "twimg.com" || url.hostname.endsWith(".twimg.com"));
  } catch { return false; }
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
    if (safeAvatarUrl(profile.avatarUrl)) {
      const image = document.createElement("img");
      image.src = profile.avatarUrl;
      image.alt = "";
      image.loading = "lazy";
      image.addEventListener("error", () => image.remove(), { once: true });
      avatar.append(image);
    }
    const copy = document.createElement("span");
    copy.className = "profile-copy";
    const name = document.createElement("strong");
    name.textContent = profile.name || profile.handle;
    const handle = document.createElement("small");
    handle.textContent = `@${profile.handle}`;
    const bio = document.createElement("span");
    bio.className = "profile-bio";
    bio.textContent = profile.bio || (profile.bioChecked ? "No bio shown" : "Bio not loaded");
    copy.append(name, handle, bio);
    row.append(checkbox, avatar, copy);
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
  currentScan = scan;
  currentStatus = status;
  const paused = status.phase === "paused";
  const pausing = status.phase === "pausing";
  const running = ["scanning", "unfollowing", "enriching", "pausing", "stopping"].includes(status.phase);
  const locked = running || paused;
  for (const id of XMassSettings.fields) $(id).disabled = locked;
  updateBioFields(locked);
  $("scanButton").hidden = locked;
  $("scanButton").disabled = locked || tabId === null || !bioReaderReady || !timingReady || !longBreakReady || !newScanReady || !pauseReady || !structuralReady;
  $("stopButton").hidden = !locked;
  $("stopButton").disabled = pausing || status.phase === "stopping";
  $("stopButton").textContent = paused ? "End run" :
    ["unfollowing", "pausing"].includes(status.phase) ? "Pause unfollow" :
    status.phase === "enriching" ? "Stop loading" : "Stop scan";
  $("scanStatus").textContent = status.message;
  const ready = scan.valid && scan.complete && (status.phase === "ready" || paused);
  if (ready && renderedVersion === -1) {
    for (const id of ["identityGroup", "bioGroup", "audienceGroup", "keepGroup"]) $(id).open = false;
    document.querySelector("main").scrollTop = 0;
  }
  $("review").hidden = !ready || scan.profiles.length === 0;
  if (ready) {
    renderProfiles(scan);
    for (const checkbox of $("profileList").querySelectorAll('input[type="checkbox"]')) checkbox.disabled = locked;
    $("selectAll").disabled = locked;
    $("selectNone").disabled = locked;
    const selected = scan.profiles.filter((profile) => profile.selected).length;
    $("selectedCount").textContent = paused ? `${status.unfollowed} of ${status.target} unfollowed` :
      `${selected} of ${scan.profiles.length} selected`;
    $("startButton").hidden = scan.profiles.length === 0;
    $("startButton").textContent = paused ? "Resume unfollow" : "Unfollow selected";
    $("startButton").disabled = (paused ? status.unfollowed >= status.target : selected === 0) ||
      !historyReady || !bioReaderReady || !timingReady || !longBreakReady || !newScanReady || !pauseReady || !structuralReady;
    $("confirmText").textContent = `Unfollow ${selected} selected profile${selected === 1 ? "" : "s"}? Keep the X tab active while it runs.`;
  } else {
    renderedVersion = -1;
    confirmationOpen = false;
    $("startButton").hidden = true;
  }
  $("confirmPanel").hidden = !confirmationOpen || !ready || paused;
  $("scanButton").textContent = ready ? "Scan again" : "Scan Following page";
  $("scanButton").classList.toggle("secondary-action", ready);
  if (["unfollowing", "pausing", "paused", "stopping", "done"].includes(status.phase)) {
    $("scanResult").textContent = `Unfollowed ${status.unfollowed} of ${status.target} selected profiles`;
  } else if (status.phase === "scanning") {
    $("scanResult").textContent = `${scan.profiles.length} matching profiles found so far`;
  } else if (ready) {
    const selected = scan.profiles.filter((profile) => profile.selected).length;
    $("scanResult").textContent = `${scan.profiles.length} matches · ${selected} selected`;
  } else if (status.phase === "ready") {
    $("scanResult").textContent = "Settings changed. Scan again to update the results.";
  } else {
    $("scanResult").textContent = "";
  }
  if (!timingReady) $("scanResult").textContent = "Refresh the X tab to load automatic intervals.";
  else if (!longBreakReady) $("scanResult").textContent = "Refresh the X tab to load the 15-minute breaks.";
  else if (!pauseReady) $("scanResult").textContent = "Refresh the X tab to enable pause and resume.";
  else if (!bioReaderReady) $("scanResult").textContent = "Refresh the X tab to load the updated bio reader.";
  else if (!newScanReady) $("scanResult").textContent = "Refresh the X tab to scan only new profiles.";
  else if (!structuralReady) $("scanResult").textContent = "Refresh the X tab to load updated profile detection.";
  else if (!historyReady) $("scanResult").textContent = "Refresh the X tab, then scan again before unfollowing.";
}

async function send(type, payload = {}) {
  return chrome.tabs.sendMessage(tabId, { type, ...payload });
}

async function refresh() {
  if (tabId === null) return;
  try {
    render(await send("GET_STATUS", { settings: XMassSettings.readForm() }));
  } catch {
    $("scanStatus").textContent = "Cannot connect to the X tab. Refresh that tab and try again.";
    $("scanResult").textContent = "";
    $("scanButton").disabled = true;
    $("startButton").hidden = true;
    $("review").hidden = true;
    $("confirmPanel").hidden = true;
    $("stopButton").hidden = true;
  }
}

async function init() {
  const saved = await chrome.storage.local.get("settings");
  XMassSettings.applyForm(saved.settings);
  updateBioFields();
  updateBadges();
  for (const id of ["identityGroup", "bioGroup", "audienceGroup", "keepGroup"]) $(id).open = false;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id && followingUrl.test(tab.url || "")) {
    tabId = tab.id;
    await refresh();
    polling = setInterval(refresh, 1000);
  } else {
    $("scanStatus").textContent = "Open an X Following page to scan profiles.";
    $("scanButton").disabled = true;
  }
}

$("settingsForm").addEventListener("input", async () => {
  updateBioFields();
  updateBadges();
  if (!$("settingsForm").checkValidity()) return;
  try {
    await chrome.storage.local.set({ settings: XMassSettings.readForm() });
    showNotice("");
    await refresh();
  } catch (error) {
    showNotice(`Could not save settings: ${error.message}`);
  }
});

$("settingsForm").addEventListener("invalid", (event) => {
  const group = event.target.closest("details");
  if (group) group.open = true;
}, true);

$("scanButton").addEventListener("click", async () => {
  confirmationOpen = false;
  $("confirmPanel").hidden = true;
  if (!$("settingsForm").reportValidity()) return;
  const settings = XMassSettings.readForm();
  const rangeError = XMassSettings.countRangeError(settings);
  if (rangeError) {
    $("audienceGroup").open = true;
    showNotice(rangeError);
    return;
  }
  try {
    await chrome.storage.local.set({ settings });
    const result = await send("SCAN", { settings });
    if (result.error) throw new Error(result.error);
    showNotice("");
    render(result);
  } catch (error) {
    showNotice(error.message);
  }
});

$("profileList").addEventListener("change", async (event) => {
  const checkbox = event.target;
  if (checkbox.type !== "checkbox") return;
  confirmationOpen = false;
  try {
    const result = await send("SELECT", { settings: XMassSettings.readForm(), handle: checkbox.dataset.handle, selected: checkbox.checked });
    if (result.error) throw new Error(result.error);
    showNotice("");
    render(result);
  } catch (error) {
    showNotice(error.message);
    await refresh();
  }
});

for (const [id, mode] of [["selectAll", "all"], ["selectNone", "none"]]) {
  $(id).addEventListener("click", async () => {
    confirmationOpen = false;
    try {
      const result = await send("SELECT", { settings: XMassSettings.readForm(), mode });
      if (result.error) throw new Error(result.error);
      showNotice("");
      render(result);
    } catch (error) {
      showNotice(error.message);
      await refresh();
    }
  });
}

$("startButton").addEventListener("click", async () => {
  if (!currentScan?.valid || !currentScan.complete || $("startButton").disabled || !currentScan.profiles.some((profile) => profile.selected)) return;
  if (currentStatus?.phase === "paused") {
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (activeTab?.id !== tabId || !followingUrl.test(activeTab.url || "")) {
        throw new Error("Return to the X Following tab and reopen the popup before resuming.");
      }
      const result = await send("RESUME", { settings: XMassSettings.readForm() });
      if (result.error) throw new Error(result.error);
      showNotice("");
      render(result);
    } catch (error) { showNotice(error.message); }
    return;
  }
  confirmationOpen = true;
  $("confirmPanel").hidden = false;
  $("confirmUnfollowButton").focus();
});

$("cancelUnfollowButton").addEventListener("click", () => {
  confirmationOpen = false;
  $("confirmPanel").hidden = true;
  $("startButton").focus();
});

$("confirmUnfollowButton").addEventListener("click", async () => {
  const settings = XMassSettings.readForm();
  if (!currentScan?.valid || !currentScan.complete || !currentScan.profiles.some((profile) => profile.selected)) return;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id !== tabId || !followingUrl.test(activeTab.url || "")) {
      throw new Error("Return to the X Following tab and reopen the popup before unfollowing.");
    }
    const linked = await send("GET_STATUS", { settings });
    if (linked.capabilities?.configurableTiming !== 1) throw new Error("Refresh the X Following tab to load configurable timing, then scan again.");
    if (linked.capabilities?.randomInterval !== 1) throw new Error("Refresh the X Following tab to load automatic intervals, then scan again.");
    if (linked.capabilities?.longBreak !== 1) throw new Error("Refresh the X Following tab to load the 15-minute breaks, then scan again.");
    if (linked.capabilities?.pauseResume !== 1) throw new Error("Refresh the X Following tab to enable pause and resume, then scan again.");
    if (linked.capabilities?.bioReadVersion !== 2) throw new Error("Refresh the X Following tab, then scan again to load bios correctly.");
    if (linked.capabilities?.scanNewOnly !== 1) throw new Error("Refresh the X Following tab, then scan again to include only new profiles.");
    if (linked.capabilities?.structuralCells !== 1) throw new Error("Refresh the X Following tab, then scan again with updated profile detection.");
    if (linked.capabilities?.unfollowHistory !== 1) throw new Error("Refresh the X Following tab, then scan again before unfollowing.");
    const result = await send("START", { settings });
    if (result.error) throw new Error(result.error);
    confirmationOpen = false;
    showNotice("");
    render(result);
  } catch (error) {
    showNotice(error.message);
  }
});

$("stopButton").addEventListener("click", async () => {
  if (currentStatus?.phase === "paused" && !confirm("End this run? Remaining profiles will not be unfollowed.")) return;
  try {
    const type = currentStatus?.phase === "unfollowing" ? "PAUSE" : "STOP";
    const result = await send(type, { settings: XMassSettings.readForm() });
    if (result.error) throw new Error(result.error);
    render(result);
  } catch (error) {
    showNotice(error.message);
  }
});

$("openFullButton").addEventListener("click", async () => {
  const url = new URL(chrome.runtime.getURL("review.html"));
  if (tabId !== null) url.searchParams.set("tabId", String(tabId));
  try {
    await chrome.tabs.create({ url: url.href });
    window.close();
  } catch (error) {
    showNotice(`Could not open full review: ${error.message}`);
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.settings) return;
  if (JSON.stringify(XMassSettings.readForm()) === JSON.stringify(changes.settings.newValue)) return;
  XMassSettings.applyForm(changes.settings.newValue);
  updateBioFields($("scanLimit").disabled);
  updateBadges();
  void refresh();
});

window.addEventListener("unload", () => clearInterval(polling));
init().catch((error) => showNotice(error.message));
