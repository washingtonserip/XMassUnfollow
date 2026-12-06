const debugKey = "debugLog:v1";
const debugLimit = 200;
let debugQueue = Promise.resolve();
const historyKey = "unfollowHistory:v1";
const historyLimit = 5000;
let historyQueue = Promise.resolve();

function queueDebug(task) {
  const result = debugQueue.then(task);
  debugQueue = result.catch(() => {});
  return result;
}

function addDebug(entry) {
  return queueDebug(async () => {
    const saved = await chrome.storage.local.get(debugKey);
    const items = Array.isArray(saved[debugKey]) ? saved[debugKey] : [];
    const now = new Date().toISOString();
    const clean = {
      level: entry.level === "warning" ? "warning" : "error",
      source: String(entry.source || "Extension").slice(0, 60),
      message: String(entry.message || "Unknown issue").slice(0, 500),
      context: String(entry.context || "").slice(0, 180),
      stack: String(entry.stack || "").slice(0, 2000)
    };
    const latest = items[0];
    if (latest && latest.level === clean.level && latest.source === clean.source &&
        latest.message === clean.message && latest.context === clean.context &&
        Date.now() - Date.parse(latest.time) < 30_000) {
      latest.time = now;
      latest.count = (latest.count || 1) + 1;
      if (clean.stack) latest.stack = clean.stack;
    } else {
      items.unshift({ id: crypto.randomUUID(), time: now, count: 1, ...clean });
    }
    await chrome.storage.local.set({ [debugKey]: items.slice(0, debugLimit) });
  });
}

function queueHistory(task) {
  const result = historyQueue.then(task);
  historyQueue = result.catch(() => {});
  return result;
}

function recordUnfollow(profile) {
  return queueHistory(async () => {
    const handle = String(profile.handle || "");
    const owner = String(profile.owner || "");
    const id = profile.id == null ? crypto.randomUUID() : String(profile.id);
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle) || !/^[A-Za-z0-9_]{1,15}$/.test(owner) ||
        (profile.id != null && !/^[a-f0-9-]{36}:[a-z0-9_]{1,15}$/.test(id))) {
      throw new Error("Invalid unfollow history record.");
    }
    let avatarUrl = "";
    try {
      const url = new URL(profile.avatarUrl || "");
      if (url.protocol === "https:" && url.hostname.endsWith(".twimg.com")) avatarUrl = url.href;
    } catch { /* A text avatar is used when no valid picture is available. */ }
    const saved = await chrome.storage.local.get(historyKey);
    const entries = Array.isArray(saved[historyKey]) ? saved[historyKey] : [];
    if (entries.some((entry) => entry.id === id)) return;
    entries.unshift({ id, time: new Date().toISOString(), owner, handle,
      name: String(profile.name || handle).slice(0, 100),
      bio: String(profile.bio || "").slice(0, 1000),
      bioChecked: Boolean(profile.bioChecked || profile.bio), avatarUrl });
    await chrome.storage.local.set({ [historyKey]: entries.slice(0, historyLimit) });
  });
}

function readUnfollowHistory() {
  return queueHistory(async () => {
    const saved = await chrome.storage.local.get(historyKey);
    const entries = Array.isArray(saved[historyKey]) ? saved[historyKey] : [];
    const owners = [...new Set(entries.filter((entry) =>
      entry && !entry.bio && !entry.bioChecked && /^[A-Za-z0-9_]{1,15}$/.test(entry.owner || ""))
      .map((entry) => `scanHistory:v1:${entry.owner.toLowerCase()}`))];
    if (!owners.length) return entries;
    const caches = await chrome.storage.local.get(owners);
    const profilesByOwner = new Map(owners.map((key) => [key,
      new Map((Array.isArray(caches[key]) ? caches[key] : [])
        .filter((profile) => profile && typeof profile.handle === "string")
        .map((profile) => [profile.handle.toLowerCase(), profile]))]));
    let changed = false;
    for (const entry of entries) {
      if (!entry || entry.bio || entry.bioChecked || typeof entry.handle !== "string") continue;
      const profile = profilesByOwner.get(`scanHistory:v1:${String(entry.owner).toLowerCase()}`)
        ?.get(entry.handle.toLowerCase());
      if (!profile) continue;
      const bio = typeof profile.bio === "string" ? profile.bio.slice(0, 1000) : "";
      if (!bio && !profile.bioChecked) continue;
      entry.bio = bio;
      entry.bioChecked = true;
      changed = true;
    }
    if (changed) await chrome.storage.local.set({ [historyKey]: entries });
    return entries;
  });
}

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.type === "DEBUG_LOG") {
    addDebug(message).then(() => reply({ ok: true }))
      .catch((error) => reply({ error: `Could not save debug entry: ${error.message}` }));
    return true;
  }
  if (message?.type === "CLEAR_DEBUG") {
    queueDebug(() => chrome.storage.local.remove(debugKey)).then(() => reply({ ok: true }))
      .catch((error) => reply({ error: `Could not clear debug log: ${error.message}` }));
    return true;
  }
  if (message?.type === "RECORD_UNFOLLOW") {
    recordUnfollow(message).then(() => reply({ ok: true }))
      .catch((error) => reply({ error: `Could not save unfollow history: ${error.message}` }));
    return true;
  }
  if (message?.type === "GET_UNFOLLOW_HISTORY") {
    readUnfollowHistory().then((entries) => reply({ entries }))
      .catch((error) => reply({ error: `Could not read unfollow history: ${error.message}` }));
    return true;
  }
  if (message?.type === "CLEAR_UNFOLLOW_HISTORY") {
    queueHistory(() => chrome.storage.local.remove(historyKey)).then(() => reply({ ok: true }))
      .catch((error) => reply({ error: `Could not clear unfollow history: ${error.message}` }));
    return true;
  }
});
