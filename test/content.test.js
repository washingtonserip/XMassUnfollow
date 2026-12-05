const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadContent(document) {
  const source = fs.readFileSync(path.join(__dirname, "../content.js"), "utf8")
    .replace(/\}\)\(\);\s*$/, "globalThis.testApi = { readHoverBio, cacheRecord, mergeCachedProfile, needsEnrichment, matches }; })();");
  const context = {
    document,
    location: { origin: "https://x.com", pathname: "/owner/following" },
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({}) } },
    MouseEvent: class { constructor(type, options) { this.type = type; this.options = options; } },
    URL,
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(source, context);
  return context.testApi;
}

test("reads the matching X hover card bio", async () => {
  const anchor = {
    href: "https://x.com/clarionrox",
    closest: () => true,
    scrollIntoView() {},
    dispatchEvent(event) { if (event.type === "mouseover") hovered = true; }
  };
  let hovered = false;
  const card = {
    querySelectorAll: () => [{ href: anchor.href }],
    querySelector: () => ({ textContent: "Mineiro, nerd, aprendiz de palpiteiro." })
  };
  const document = { body: {}, querySelectorAll: () => hovered ? [card] : [] };
  const api = loadContent(document);
  const cell = { querySelectorAll: () => [anchor] };
  const bio = await api.readHoverBio({ handle: "clarionrox", cell }, { stopped: false, path: "/owner/following" });
  assert.equal(bio, "Mineiro, nerd, aprendiz de palpiteiro.");
});

test("unknown bios stay unknown in old cache and cannot match the no-bio filter", () => {
  const api = loadContent({ body: {}, querySelectorAll: () => [] });
  const oldRecord = { handle: "clarionrox", bio: "", detailsChecked: true };
  const cached = api.cacheRecord(oldRecord);
  assert.equal(cached.bioChecked, false);
  assert.equal(api.needsEnrichment(cached), true);
  const cell = { querySelectorAll: () => [{ getAttribute: () => "profile-unfollow", textContent: "Following" }] };
  const profile = api.mergeCachedProfile({ handle: "clarionrox", name: "Clarion", bio: "", bioChecked: false, cell }, cached);
  assert.equal(api.matches(profile, { bioMode: "none" }), false);
  profile.bioChecked = true;
  assert.equal(api.matches(profile, { bioMode: "none" }), true);
});
