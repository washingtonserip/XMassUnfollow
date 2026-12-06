const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadContent(document, storageData = {}, random = Math.random) {
  const source = fs.readFileSync(path.join(__dirname, "../content.js"), "utf8")
    .replace(/\}\)\(\);\s*$/, "globalThis.testApi = { profileFromCell, readHoverBio, cacheRecord, cachedEntries, mergeCachedProfile, needsEnrichment, matches, randomIntervalSeconds, validSettings }; })();");
  const testMath = Object.create(Math);
  testMath.random = random;
  const context = {
    document,
    location: { origin: "https://x.com", pathname: "/owner/following" },
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({}) },
      storage: { local: { get: async (key) => ({ [key]: storageData[key] }) } } },
    MouseEvent: class { constructor(type, options) { this.type = type; this.options = options; } },
    URL,
    Math: testMath,
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(source, context);
  return context.testApi;
}

test("unfollow intervals cover 1 through 30 seconds without a delay setting", () => {
  const document = { body: {}, querySelectorAll: () => [] };
  assert.equal(loadContent(document, {}, () => 0).randomIntervalSeconds(), 1);
  assert.equal(loadContent(document, {}, () => 0.999999999).randomIntervalSeconds(), 30);
  assert.equal(loadContent(document).validSettings({ scanLimit: 20, bioMode: "any" }), true);
});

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

test("reads visible names and bios from Following rows with current X markup", () => {
  const api = loadContent({ body: {}, querySelectorAll: () => [] });
  const profile = (handle, visibleText) => {
    const anchor = { href: `https://x.com/${handle}`, innerText: "" };
    const cell = {
      innerText: visibleText,
      querySelector: () => null,
      querySelectorAll: (selector) => selector === 'a[href^="/"]' ? [anchor] : []
    };
    return api.profileFromCell(cell);
  };
  const sonobased = profile("sonobased", "sono.🇵🇸🇱🇧\n@sonobased\nFollowing\nEntre o Código da Espada e o Perfume da Rosa");
  assert.equal(sonobased.name, "sono.🇵🇸🇱🇧");
  assert.equal(sonobased.bio, "Entre o Código da Espada e o Perfume da Rosa");
  assert.equal(sonobased.bioChecked, true);
  const livesanches = profile("livesanches", "Felipe Sanches\n@livesanches\nFollowing\nSolo founder of FluxoSmart.\nBuilding in public, sharing every real number on the way.");
  assert.equal(livesanches.bio, "Solo founder of FluxoSmart. Building in public, sharing every real number on the way.");
});

test("old cached empty bios are rechecked on the next scan", async () => {
  const key = "scanHistory:v1:owner";
  const api = loadContent({ body: {}, querySelectorAll: () => [] }, { [key]: [
    { handle: "sonobased", bio: "", bioChecked: true, detailsChecked: true }
  ] });
  const entries = await api.cachedEntries("/owner/following");
  assert.equal(entries.get("sonobased").bioChecked, false);
  assert.equal(entries.get("sonobased").bioReadVersion, 2);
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
