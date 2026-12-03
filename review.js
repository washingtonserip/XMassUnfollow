const $ = (id) => document.getElementById(id);
const fields = ["scanLimit", "delay", "include", "exclude", "skipVerified", "skipFollowers"];
let tabId = null;
let polling = null;
let renderedVersion = -1;

function settingsFromForm() {
  return {
    scanLimit: Number($("scanLimit").value),
    delay: Number($("delay").value),
    include: $("include").value.trim(),
    exclude: $("exclude").value.trim(),
    skipVerified: $("skipVerified").checked,
    skipFollowers: $("skipFollowers").checked
  };
}

function showNotice(message, error = false) {
  $("pageNotice").textContent = message;
  $("pageNotice").classList.toggle("error", error);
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
    bio.textContent = profile.bio || "No bio shown";
    text.append(name, detail, bio);
    row.append(checkbox, avatar, text);
    list.append(row);
  }
  list.scrollTop = scrollTop;
}

function render(result) {
  const { status, scan } = result;
  const running = status.phase === "scanning" || status.phase === "unfollowing";
  $("scanButton").hidden = running;
  $("startButton").hidden = running;
  $("stopButton").hidden = !running;
  for (const id of fields) $(id).disabled = running;
  $("scanButton").disabled = tabId === null;
  const reviewReady = scan.valid && scan.complete;
  $("review").hidden = !reviewReady;
  if (reviewReady) {
    renderProfiles(scan);
    const selected = scan.profiles.filter((p) => p.selected).length;
    $("selectedCount").textContent = `${selected} of ${scan.profiles.length} selected`;
    $("startButton").disabled = status.phase === "done" || selected === 0;
  } else {
    renderedVersion = -1;
    $("startButton").disabled = true;
  }
  $("preview").textContent = !scan.valid ? "Scan the page to see matching profiles." :
    scan.complete ? `${scan.profiles.length} matching profiles found among ${status.scanned} checked. Review the list below.` :
    `${scan.profiles.length} matching profiles found so far among ${status.scanned} checked.`;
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
      else $(id).value = saved.settings[id];
    }
  }
  const requestedTabId = Number(new URLSearchParams(location.search).get("tabId"));
  if (Number.isSafeInteger(requestedTabId) && requestedTabId > 0) {
    tabId = requestedTabId;
    $("scanButton").disabled = false;
    $("xTabButton").disabled = false;
    await refresh();
    polling = setInterval(refresh, 1000);
  } else {
    showNotice("Open an X Following page, then click the extension button from that tab.", true);
    $("scanButton").disabled = true;
  }
}

$("xTabButton").addEventListener("click", async () => {
  try {
    await chrome.tabs.update(tabId, { active: true });
  } catch {
    showNotice("The linked X tab is no longer open.", true);
  }
});

$("settingsForm").addEventListener("input", async () => {
  if (!$("settingsForm").checkValidity()) return;
  await chrome.storage.local.set({ settings: settingsFromForm() });
  if (tabId !== null) refresh();
});

$("scanButton").addEventListener("click", async () => {
  const settings = settingsFromForm();
  if (!$("settingsForm").checkValidity()) {
    $("settingsForm").reportValidity();
    return;
  }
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
    showNotice("Choose a scan limit of 1–500 profiles and a pause of 2–60 seconds.", true);
    return;
  }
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

window.addEventListener("unload", () => clearInterval(polling));
init().catch((error) => showNotice(error.message, true));
