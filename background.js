const followingUrl = /^https:\/\/(www\.)?x\.com\/[A-Za-z0-9_]{1,15}\/following\/?(?:[?#]|$)/i;

chrome.action.onClicked.addListener(async (tab) => {
  const targetId = tab.url && followingUrl.test(tab.url) ? tab.id : null;
  const url = new URL(chrome.runtime.getURL("review.html"));
  if (targetId !== null && targetId !== undefined) url.searchParams.set("tabId", String(targetId));
  await chrome.tabs.create({ url: url.href, openerTabId: tab.id });
});
