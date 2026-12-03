const followingUrl = /^https:\/\/(www\.)?x\.com\/[A-Za-z0-9_]{1,15}\/following\/?(?:[?#]|$)/i;
const debugKey = "debugLog:v1";
const debugLimit = 200;
let debugQueue = Promise.resolve();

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
});

chrome.action.onClicked.addListener(async (tab) => {
  try {
    const targetId = tab.url && followingUrl.test(tab.url) ? tab.id : null;
    const url = new URL(chrome.runtime.getURL("review.html"));
    if (targetId !== null && targetId !== undefined) url.searchParams.set("tabId", String(targetId));
    await chrome.tabs.create({ url: url.href, openerTabId: tab.id });
  } catch (error) {
    try {
      await addDebug({ level: "error", source: "Extension", message: error.message, context: "Opening review tab", stack: error.stack });
    } catch { /* A storage failure cannot be saved to the debug log. */ }
  }
});
