const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadContent(document, storageData = {}, random = Math.random, options = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../content.js"), "utf8")
    .replace(/\}\)\(\);\s*$/, "globalThis.testApi = { profileFromCell, readHoverBio, cacheRecord, cachedEntries, needsEnrichment, matches, randomIntervalSeconds, delayPlan, waitForDelay, validSettings }; })();");
  const testMath = Object.create(Math);
  testMath.random = random;
  let listener;
  const context = {
    document,
    location: { origin: "https://x.com", pathname: "/owner/following" },
    chrome: { runtime: { onMessage: { addListener(callback) { listener = callback; } }, sendMessage: async () => ({}) },
      storage: { local: { get: async (key) => ({ [key]: storageData[key] }), set: async (value) => Object.assign(storageData, value) } } },
    MouseEvent: class { constructor(type, options) { this.type = type; this.options = options; } },
    AbortController,
    fetch: options.fetch || (async () => ({ ok: false, status: 404 })),
    window: options.window || { innerHeight: 800, scrollBy() {} },
    URL,
    Date: options.Date || Date,
    Math: testMath,
    setTimeout: options.setTimeout || setTimeout,
    clearTimeout: options.clearTimeout || clearTimeout
  };
  vm.runInNewContext(source, context);
  return { ...context.testApi, send(type, payload = {}) {
    let result;
    listener({ type, ...payload }, {}, (reply) => { result = reply; });
    return result;
  } };
}

test("unfollow intervals cover 1 through 30 seconds without a delay setting", () => {
  const document = { body: {}, querySelectorAll: () => [] };
  assert.equal(loadContent(document, {}, () => 0).randomIntervalSeconds(), 1);
  assert.equal(loadContent(document, {}, () => 0.999999999).randomIntervalSeconds(), 30);
  assert.equal(loadContent(document).validSettings({ scanLimit: 20, bioMode: "any" }), true);
});

test("every 30 confirmed unfollows adds an interruptible 15-minute break", async () => {
  let now = 0;
  const document = { body: {}, querySelectorAll: () => [] };
  const api = loadContent(document, {}, () => 0, {
    Date: class extends Date { static now() { return now; } },
    setTimeout: (callback, ms) => { now += ms; queueMicrotask(callback); return 1; },
    clearTimeout: () => {}
  });
  assert.deepEqual(Array.from(api.delayPlan(29), (delay) => delay.seconds), [1]);
  assert.deepEqual(Array.from(api.delayPlan(30), (delay) => delay.seconds), [900, 1]);
  assert.deepEqual(Array.from(api.delayPlan(60), (delay) => delay.seconds), [900, 1]);
  const run = { stopped: false, path: "/owner/following" };
  await api.waitForDelay(run, "nextprofile", api.delayPlan(30)[0], 30);
  assert.equal(now, 900_000);
  assert.match(api.send("GET_STATUS").status.message, /15-minute break after 30 unfollows/);

  const interrupted = { stopped: false, path: "/owner/following" };
  now = 0;
  const stopApi = loadContent(document, {}, () => 0, {
    Date: class extends Date { static now() { return now; } },
    setTimeout: (callback, ms) => { now += ms; interrupted.stopped = true; queueMicrotask(callback); return 1; },
    clearTimeout: () => {}
  });
  await stopApi.waitForDelay(interrupted, "nextprofile", stopApi.delayPlan(30)[0], 30);
  assert.equal(now, 1000);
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

test("old cached empty bios remain marked for cache enrichment", async () => {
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
  const profile = { ...cached, cell };
  assert.equal(api.matches(profile, { bioMode: "none" }), false);
  profile.bioChecked = true;
  assert.equal(api.matches(profile, { bioMode: "none" }), true);
});

test("scan limit counts only new profiles and scrolls past cached profiles", async () => {
  const cacheKey = "scanHistory:v1:owner";
  const storageData = { [cacheKey]: [{ handle: "alreadyseen", name: "Already seen", bio: "Old bio" }] };
  const cell = (handle) => ({
    innerText: `${handle}\n@${handle}\nFollowing\nBio for ${handle}`,
    querySelector: () => null,
    querySelectorAll(selector) {
      if (selector === 'a[href^="/"]') return [{ href: `https://x.com/${handle}` }];
      if (selector === 'button, [role="button"]') return [{ getAttribute: () => "user-unfollow", textContent: "Following" }];
      return [];
    }
  });
  const visible = [cell("alreadyseen")];
  const document = { body: {}, querySelectorAll: (selector) => selector === '[data-testid="UserCell"]' ? visible : [] };
  let scrolls = 0;
  const api = loadContent(document, storageData, Math.random, {
    window: { innerHeight: 800, scrollBy() {
      scrolls++;
      if (scrolls === 1) visible.push(cell("newone"));
      if (scrolls === 2) visible.push(cell("newtwo"));
    } },
    setTimeout: (callback) => { queueMicrotask(callback); return 1; },
    clearTimeout: () => {}
  });
  const settings = { scanLimit: 2, bioMode: "any" };
  api.send("SCAN", { settings });
  let result;
  for (let i = 0; i < 100; i++) {
    result = api.send("GET_STATUS", { settings });
    if (result.status.phase === "ready") break;
    await new Promise(setImmediate);
  }
  assert.equal(result.status.phase, "ready");
  assert.equal(result.status.scanned, 2);
  assert.equal(result.status.skippedCached, 1);
  assert.equal(scrolls, 2);
  assert.deepEqual(Array.from(result.scan.profiles, (profile) => profile.handle), ["newone", "newtwo"]);
  assert.deepEqual(Array.from(storageData[cacheKey], (profile) => profile.handle), ["alreadyseen", "newone", "newtwo"]);

  api.send("SCAN", { settings });
  for (let i = 0; i < 100; i++) {
    result = api.send("GET_STATUS", { settings });
    if (result.status.phase === "ready") break;
    await new Promise(setImmediate);
  }
  assert.equal(result.status.scanned, 0);
  assert.equal(result.status.skippedCached, 3);
  assert.equal(result.scan.profiles.length, 0);
  assert.match(result.status.message, /No new profiles found/);
});
