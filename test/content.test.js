const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadContent(document, storageData = {}, random = Math.random, options = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../content.js"), "utf8")
    .replace(/\}\)\(\);\s*$/, "globalThis.testApi = { profileFromCell, readHoverBio, cacheRecord, cachedEntries, needsEnrichment, matches, randomIntervalSeconds, delayPlan, waitForDelay, validSettings, userCells, waitForConfirmation, setRun(run, values) { job = run; status = { ...status, ...values }; }, setUnfollow(implementation) { unfollow = implementation; } }; })();");
  const testMath = Object.create(Math);
  testMath.random = random;
  let listener;
  const context = {
    document,
    location: { origin: "https://x.com", pathname: "/owner/following" },
    chrome: { runtime: { onMessage: { addListener(callback) { listener = callback; } }, sendMessage: options.sendMessage || (async () => ({})) },
      storage: { local: { get: async (key) => ({ [key]: storageData[key] }), set: async (value) => Object.assign(storageData, value) } } },
    MouseEvent: class { constructor(type, options) { this.type = type; this.options = options; } },
    AbortController,
    crypto: require("node:crypto").webcrypto,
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

test("pause and resume keep unfollow progress and freeze the long break", async () => {
  let now = 0;
  let api;
  let pausedStatus;
  const run = { type: "unfollow", stopped: false, pauseRequested: false,
    path: "/owner/following", selected: new Set(Array.from({ length: 113 }, (_, i) => `user${i}`)) };
  api = loadContent({ body: {}, querySelectorAll: () => [] }, {}, () => 0, {
    Date: class extends Date { static now() { return now; } },
    setTimeout: (callback, ms) => {
      now += ms;
      if (now === 1000) assert.equal(api.send("PAUSE").status.phase, "pausing");
      if (now === 1200) pausedStatus = api.send("GET_STATUS").status;
      if (now >= 5000 && run.pauseRequested) assert.equal(api.send("RESUME").status.phase, "unfollowing");
      setImmediate(callback);
      return 1;
    },
    clearTimeout: () => {}
  });
  api.setRun(run, { phase: "unfollowing", unfollowed: 65, target: 113 });
  await api.waitForDelay(run, "nextprofile", { kind: "break", seconds: 900 }, 65);
  assert.equal(pausedStatus.phase, "paused");
  assert.equal(pausedStatus.unfollowed, 65);
  assert.equal(api.send("GET_STATUS").status.unfollowed, 65);
  assert.equal(run.selected.size, 113);
  assert.equal(now, 904_000);
});

test("a paused unfollow run resumes remaining profiles without repeating completed ones", async () => {
  const handles = ["alice", "bob", "carol"];
  const cells = handles.map((handle) => ({
    innerText: `${handle}\n@${handle}\nFollowing\nBio for ${handle}`,
    querySelector: () => null,
    querySelectorAll(selector) {
      if (selector === 'a[href^="/"]') return [{ href: `https://x.com/${handle}` }];
      if (selector === 'button, [role="button"]') return [{ getAttribute: () => "user-unfollow", textContent: "Following" }];
      return [];
    }
  }));
  const document = { body: {}, querySelectorAll: (selector) => selector === '[data-testid="UserCell"]' ? cells : [] };
  let now = 0;
  let nextTimer = 0;
  const timers = new Set();
  const actions = [];
  let api;
  let pauseSent = false;
  const settings = { scanLimit: 3, bioMode: "any" };
  api = loadContent(document, {}, () => 0, {
    Date: class extends Date { static now() { return now; } },
    window: { innerHeight: 800, scrollTo() {}, scrollBy() {} },
    setTimeout(callback, ms) {
      const id = ++nextTimer;
      timers.add(id);
      setImmediate(() => {
        if (!timers.delete(id)) return;
        now += ms;
        callback();
      });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    sendMessage: async (message) => {
      if (message.type === "RECORD_UNFOLLOW" && !pauseSent) {
        pauseSent = true;
        api.send("PAUSE", { settings });
      }
      return { ok: true };
    }
  });
  api.setUnfollow(async (profile) => { actions.push(profile.handle); return true; });
  api.send("SCAN", { settings });
  let state;
  for (let i = 0; i < 100; i++) {
    state = api.send("GET_STATUS", { settings });
    if (state.status.phase === "ready") break;
    await new Promise(setImmediate);
  }
  assert.equal(state.status.phase, "ready");
  api.send("START", { settings });
  for (let i = 0; i < 100; i++) {
    state = api.send("GET_STATUS", { settings });
    if (state.status.phase === "paused") break;
    await new Promise(setImmediate);
  }
  assert.equal(state.status.phase, "paused");
  assert.equal(state.status.unfollowed, 1);
  assert.deepEqual(actions, ["alice"]);
  assert.equal(api.send("RESUME", { settings }).status.unfollowed, 1);
  for (let i = 0; i < 100; i++) {
    state = api.send("GET_STATUS", { settings });
    if (state.status.phase === "done") break;
    await new Promise(setImmediate);
  }
  assert.equal(state.status.phase, "done");
  assert.equal(state.status.unfollowed, 3);
  assert.deepEqual(actions, handles);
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

function makeDomNode(tagName, props = {}, children = []) {
  const node = {
    tagName: tagName.toUpperCase(),
    parentElement: null,
    children: [],
    getAttribute: (name) => props.attrs?.[name] ?? null,
    closest(selector) {
      const selectors = selector.split(",").map((s) => s.trim());
      let cur = this;
      while (cur) {
        if (selectors.some((sel) => matchesSimpleSelector(cur, sel))) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    querySelectorAll(selector) {
      const selectors = selector.split(",").map((s) => s.trim());
      const hits = [];
      const visit = (cur) => {
        for (const child of cur.children) {
          if (selectors.some((sel) => matchesSimpleSelector(child, sel))) hits.push(child);
          visit(child);
        }
      };
      visit(this);
      return hits;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    ...props
  };
  for (const child of children) {
    child.parentElement = node;
    node.children.push(child);
  }
  return node;
}

function matchesSimpleSelector(node, selector) {
  if (selector === "button") return node.tagName === "BUTTON";
  if (selector === '[role="button"]') return node.getAttribute("role") === "button";
  if (selector === "a[href]") return node.tagName === "A" && typeof node.href === "string";
  if (selector === 'a[href^="/"]') return node.tagName === "A" && typeof node.href === "string" && node.href.startsWith("/");
  if (selector === "span") return node.tagName === "SPAN";
  if (selector === "div") return node.tagName === "DIV";
  if (selector === "main") return node.tagName === "MAIN";
  if (selector === "aside") return node.tagName === "ASIDE";
  if (selector === "nav") return node.tagName === "NAV";
  if (selector === "header") return node.tagName === "HEADER";
  if (selector === "footer") return node.tagName === "FOOTER";
  if (selector === "h1") return node.tagName === "H1";
  if (selector === "h2") return node.tagName === "H2";
  if (selector === "svg title") return node.tagName === "TITLE" && node.parentElement?.tagName === "SVG";
  const attrExact = selector.match(/^\[([a-z-]+)="([^"]+)"\]$/i);
  if (attrExact) return node.getAttribute(attrExact[1]) === attrExact[2];
  const attrContains = selector.match(/^\[([a-z-]+)\*="([^"]+)"\]$/i);
  if (attrContains) return (node.getAttribute(attrContains[1]) || "").includes(attrContains[2]);
  return false;
}

for (const ui of [
  { lang: "English", following: "Following", unfollow: "Unfollow", followsYou: "Follows you" },
  { lang: "Portuguese", following: "Seguindo", unfollow: "Deixar de seguir", followsYou: "Segue você" }
]) test(`finds Following rows and filters non-followers when X omits data-testid attributes (${ui.lang})`, async () => {
  const buildRow = ({ name, handle, followsYou, bio, mention, buttonLabel = ui.following }) => {
    const bioChildren = mention ? [makeDomNode("a", { href: `https://x.com/${mention}`, textContent: `@${mention}` })] : [];
    const headerChildren = [
      makeDomNode("a", { href: `https://x.com/${handle}`, textContent: name, scrollIntoView() {}, dispatchEvent() {} }),
      makeDomNode("a", { href: `https://x.com/${handle}`, textContent: `@${handle}`, scrollIntoView() {}, dispatchEvent() {} }),
      ...(followsYou ? [makeDomNode("div", { textContent: ui.followsYou })] : [])
    ];
    return makeDomNode("div", {
      innerText: [name, `@${handle}`, ...(followsYou ? [ui.followsYou] : []), buttonLabel, ...(bio ? [bio] : [])].join("\n")
    }, [
      makeDomNode("div", {}, [
        makeDomNode("div", {}, headerChildren),
        makeDomNode("button", { textContent: buttonLabel, attrs: { "aria-label": `${ui.unfollow} @${handle}` } })
      ]),
      ...(bio ? [makeDomNode("div", { textContent: bio }, bioChildren)] : [])
    ]);
  };

  const followerRow = buildRow({ name: "Felco", handle: "felco84", followsYou: true, bio: "" });
  const nonFollowerRow = buildRow({
    name: "Renato Moicano", handle: "moicanoufc", followsYou: false,
    bio: "@moneynoicanomma sponsoring: test@example.com", mention: "moneynoicanomma"
  });
  const sidebarRow = buildRow({ name: "Sidebar User", handle: "sidebaruser", followsYou: false, bio: "Should be ignored", buttonLabel: ui.following });
  const aside = makeDomNode("aside", {}, [sidebarRow]);
  const tabsHeader = makeDomNode("div", {}, [
    makeDomNode("h2", { textContent: "Washington.ltda" }),
    makeDomNode("div", { attrs: { role: "tablist" } })
  ]);
  const listContainer = makeDomNode("div", {}, [followerRow, nonFollowerRow]);
  const main = makeDomNode("main", {}, [tabsHeader, listContainer]);
  const body = makeDomNode("body", {}, [main, aside]);
  const document = {
    body,
    documentElement: makeDomNode("html", {}, [body]),
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector)
  };

  const api = loadContent(document, {}, Math.random, {
    window: { innerHeight: 800, scrollY: 0, scrollBy() {} },
    setTimeout: (callback) => { queueMicrotask(callback); return 1; },
    clearTimeout: () => {}
  });
  assert.equal(api.userCells().length, 2);

  const settings = { scanLimit: 15, bioMode: "any", skipFollowers: true };
  api.send("SCAN", { settings });
  let result;
  for (let i = 0; i < 100; i++) {
    result = api.send("GET_STATUS", { settings });
    if (result.status.phase === "ready") break;
    await new Promise(setImmediate);
  }
  assert.equal(result.status.phase, "ready");
  assert.equal(result.status.scanned, 2);
  assert.deepEqual(Array.from(result.scan.profiles, (p) => p.handle), ["moicanoufc"]);
  assert.equal(result.scan.profiles[0].bio, "@moneynoicanomma sponsoring: test@example.com");
});

test("matches XDS confirmation dialog and hover card without legacy data-testid attributes", async () => {
  const confirmButton = makeDomNode("button", { textContent: "Unfollow" });
  const dialog = makeDomNode("div", {
    attrs: { "data-slot": "xds-dialog" },
    textContent: "Unfollow @moicanoufc? Their posts will no longer show up."
  }, [confirmButton]);
  const hoverCard = makeDomNode("div", {
    attrs: { "data-slot": "xds-hover-card" },
    innerText: "Renato Moicano\n@moicanoufc\n100 Following\n500 Followers\nUFC lightweight contender"
  }, [
    makeDomNode("a", { href: "https://x.com/moicanoufc", textContent: "@moicanoufc" })
  ]);
  const anchor = makeDomNode("a", {
    href: "https://x.com/moicanoufc",
    textContent: "@moicanoufc",
    scrollIntoView() {},
    dispatchEvent() {}
  });
  const cell = makeDomNode("div", {}, [anchor]);
  const body = makeDomNode("body", {}, [cell, dialog, hoverCard]);
  const document = {
    body,
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector)
  };
  const api = loadContent(document, {}, Math.random, {
    setTimeout: (callback) => { queueMicrotask(callback); return 1; },
    clearTimeout: () => {}
  });
  const foundConfirm = await api.waitForConfirmation("moicanoufc", { stopped: false });
  assert.equal(foundConfirm, confirmButton);
  const hoverBio = await api.readHoverBio({ handle: "moicanoufc", cell }, { stopped: false, path: "/owner/following" });
  assert.equal(hoverBio, "UFC lightweight contender");
});

test("matches Portuguese confirmation dialog buttons", async () => {
  const confirmButton = makeDomNode("button", { textContent: "Deixar de seguir" });
  const cancelButton = makeDomNode("button", { textContent: "Cancelar" });
  const dialog = makeDomNode("div", {
    attrs: { role: "dialog" },
    textContent: "Deixar de seguir Renato Moicano? Os posts dele não aparecerão mais."
  }, [confirmButton, cancelButton]);
  const body = makeDomNode("body", {}, [dialog]);
  const document = {
    body,
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector)
  };
  const api = loadContent(document, {}, Math.random, {
    setTimeout: (callback) => { queueMicrotask(callback); return 1; },
    clearTimeout: () => {}
  });
  assert.equal(await api.waitForConfirmation("moicanoufc", { stopped: false }, "Renato Moicano"), confirmButton);
});


for (const handle of ["grok", "_kaitodev", "omeralpi_"]) test(`skips hover cards and non-breaking spaces when confirming @${handle}`, async () => {
  const hoverButton = makeDomNode("button", { textContent: "Seguindo" });
  const hoverCard = makeDomNode("div", {
    attrs: { role: "dialog", "data-testid": "HoverCard" },
    textContent: `Name @${handle} Seguindo 10 Seguindo 20 Seguidores`
  }, [hoverButton]);
  const confirmButton = makeDomNode("button", { textContent: "Deixar\u00a0de\u00a0seguir" });
  const cancelButton = makeDomNode("button", { textContent: "Cancelar" });
  const popup = makeDomNode("div", {
    attrs: { role: "alertdialog" },
    textContent: `Deixar de seguir @${handle}? Os posts dessa pessoa não aparecerão mais.`
  }, [cancelButton, confirmButton]);
  const layer = makeDomNode("div", { attrs: { role: "dialog" }, textContent: `Deixar de seguir @${handle}?` }, [popup]);
  const body = makeDomNode("body", {}, [hoverCard, layer]);
  const document = {
    body,
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector)
  };
  const api = loadContent(document, {}, Math.random, {
    setTimeout: (callback) => { queueMicrotask(callback); return 1; },
    clearTimeout: () => {}
  });
  assert.equal(await api.waitForConfirmation(handle, { stopped: false }, "Name"), confirmButton);
});

test("does not confirm a dialog for a longer handle that starts with the target handle", async () => {
  const confirmButton = makeDomNode("button", { textContent: "Deixar de seguir" });
  const dialog = makeDomNode("div", { attrs: { role: "dialog" }, textContent: "Deixar de seguir @grokking?" }, [confirmButton]);
  const body = makeDomNode("body", {}, [dialog]);
  const document = { body, querySelectorAll: (s) => body.querySelectorAll(s), querySelector: (s) => body.querySelector(s) };
  const api = loadContent(document, {}, Math.random, {
    setTimeout: (callback) => { queueMicrotask(callback); return 1; },
    clearTimeout: () => {}
  });
  assert.equal(await api.waitForConfirmation("grok", { stopped: false }), null);
});

test("custom intervals and batch breaks drive the delay plan and reject invalid settings", () => {
  const document = { body: {}, querySelectorAll: () => [] };
  const settings = { scanLimit: 50, intervalMin: 5, intervalMax: 10, breakMinutes: 2, breakAfter: 4 };
  const api = loadContent(document, {}, () => 0);
  assert.equal(api.randomIntervalSeconds(settings), 5);
  assert.equal(loadContent(document, {}, () => 0.999999).randomIntervalSeconds(settings), 10);
  assert.deepEqual(Array.from(api.delayPlan(3, settings), (delay) => delay.seconds), [5]);
  assert.deepEqual(Array.from(api.delayPlan(4, settings), (delay) => delay.seconds), [120, 5]);
  assert.equal(api.validSettings(settings), true);
  for (const change of [{ intervalMin: 11 }, { intervalMax: NaN }, { breakAfter: 0 }, { breakMinutes: -1 }, { intervalMin: 1.5 }]) {
    assert.equal(api.validSettings({ ...settings, ...change }), false);
  }
});
