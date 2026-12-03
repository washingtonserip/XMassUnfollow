(() => {
  const cellSelector = '[data-testid="UserCell"]';
  const handlePattern = /^\/[A-Za-z0-9_]{1,15}\/?$/;
  let job = null;
  let scan = null;
  let status = { phase: "idle", unfollowed: 0, scanned: 0, target: 0, message: "Scan the page to review profiles." };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isFollowingPage = () => /^\/[A-Za-z0-9_]{1,15}\/following\/?$/.test(location.pathname);

  function profileFromCell(cell) {
    const anchor = [...cell.querySelectorAll('a[href^="/"]')]
      .find((a) => handlePattern.test(new URL(a.href).pathname));
    if (!anchor) return null;
    const handle = new URL(anchor.href).pathname.split("/")[1];
    const nameBlock = cell.querySelector('[data-testid="User-Name"]');
    const name = (nameBlock?.innerText || anchor.innerText || handle).split("\n")[0].trim();
    const avatar = cell.querySelector('[data-testid^="UserAvatar-Container"] img, img[src*="/profile_images/"]');
    let avatarUrl = "";
    if (avatar?.src) {
      try {
        const url = new URL(avatar.currentSrc || avatar.src);
        if (url.protocol === "https:" && (url.hostname === "twimg.com" || url.hostname.endsWith(".twimg.com"))) {
          avatarUrl = url.href;
        }
      } catch { /* Keep the text avatar if X supplies an invalid image URL. */ }
    }
    const explicitBio = cell.querySelector('[data-testid="UserDescription"], [data-testid="UserBio"]');
    const bioNode = explicitBio || [...cell.querySelectorAll('[dir="auto"]')].find((node) => {
      if (nameBlock?.contains(node) || node.closest('button, [role="button"]')) return false;
      const value = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
      return value && value !== name && value !== handle && value !== `@${handle}` && value !== "Follows you";
    });
    const bio = (bioNode?.innerText || bioNode?.textContent || "").replace(/\s+/g, " ").trim();
    const verified = Boolean(cell.querySelector('[data-testid="icon-verified"], [aria-label="Verified account"]'));
    const followsYou = [...cell.querySelectorAll("span")].some((s) => s.textContent.trim() === "Follows you");
    return { handle, name, bio, avatarUrl, verified, followsYou, cell };
  }

  function followingButton(cell) {
    return [...cell.querySelectorAll('button, [role="button"]')].find((button) => {
      const testId = button.getAttribute("data-testid") || "";
      return testId.endsWith("-unfollow") || button.textContent.trim() === "Following";
    });
  }

  function matches(profile, settings) {
    if (!followingButton(profile.cell)) return false;
    const haystack = `${profile.name} @${profile.handle}`.toLocaleLowerCase();
    if (settings.include && !haystack.includes(settings.include.toLocaleLowerCase())) return false;
    if (settings.exclude && haystack.includes(settings.exclude.toLocaleLowerCase())) return false;
    if (settings.skipVerified && profile.verified) return false;
    if (settings.skipFollowers && profile.followsYou) return false;
    return true;
  }

  function filterKey(settings) {
    return JSON.stringify([settings.scanLimit, (settings.include || "").trim().toLocaleLowerCase(),
      (settings.exclude || "").trim().toLocaleLowerCase(),
      Boolean(settings.skipVerified), Boolean(settings.skipFollowers)]);
  }

  function publicScan(settings) {
    const valid = scan && scan.path === location.pathname && scan.key === filterKey(settings);
    return {
      valid: Boolean(valid),
      complete: Boolean(valid && scan.complete),
      version: valid ? scan.version : 0,
      profiles: valid ? [...scan.profiles.values()].map((p) => ({ ...p, selected: scan.selected.has(p.handle.toLowerCase()) })) : []
    };
  }

  function response(settings) {
    return { status: { ...status }, scan: publicScan(settings) };
  }

  function validSettings(settings) {
    return settings && Number.isInteger(settings.scanLimit) && settings.scanLimit >= 1 && settings.scanLimit <= 500 &&
      Number.isInteger(settings.delay) && settings.delay >= 2 && settings.delay <= 60;
  }

  function update(message) {
    status = { ...status, message };
  }

  async function waitForConfirmation(handle, run) {
    for (let i = 0; i < 30; i++) {
      if (run.stopped) return null;
      const dialog = document.querySelector('[data-testid="confirmationSheetDialog"], [role="dialog"]');
      const button = dialog?.querySelector('[data-testid="confirmationSheetConfirm"]');
      if (button && dialog.textContent.toLowerCase().includes(`@${handle.toLowerCase()}`)) return button;
      await sleep(100);
    }
    return null;
  }

  function dismissConfirmation() {
    const dialog = document.querySelector('[data-testid="confirmationSheetDialog"], [role="dialog"]');
    dialog?.querySelector('[data-testid="confirmationSheetCancel"]')?.click();
  }

  async function waitForUnfollow(handle) {
    for (let i = 0; i < 40; i++) {
      const cell = [...document.querySelectorAll(cellSelector)]
        .find((item) => profileFromCell(item)?.handle.toLowerCase() === handle.toLowerCase());
      if (!cell || !followingButton(cell)) return true;
      await sleep(200);
    }
    return false;
  }

  async function unfollow(profile, run) {
    const button = followingButton(profile.cell);
    if (!button || !profile.cell.isConnected) return false;
    profile.cell.scrollIntoView({ block: "center", behavior: "auto" });
    await sleep(250);
    if (run.stopped || !isFollowingPage() || location.pathname !== run.path) return false;
    button.click();
    const confirmButton = await waitForConfirmation(profile.handle, run);
    if (!confirmButton) {
      dismissConfirmation();
      if (run.stopped) return false;
      throw new Error(`Could not verify the confirmation for @${profile.handle}. Stopped.`);
    }
    if (run.stopped || location.pathname !== run.path) {
      dismissConfirmation();
      return false;
    }
    confirmButton.click();
    if (!await waitForUnfollow(profile.handle)) {
      throw new Error(`Could not confirm @${profile.handle} was unfollowed. Stopped.`);
    }
    return true;
  }

  async function scanPage(run) {
    const seen = new Set();
    let idle = 0;
    try {
      while (!run.stopped) {
        if (location.pathname !== run.path) throw new Error("Page changed. Scan stopped.");
        const fresh = [...document.querySelectorAll(cellSelector)].map(profileFromCell).filter(Boolean)
          .filter((p) => !seen.has(p.handle.toLowerCase()));
        if (fresh.length) idle = 0;
        for (const profile of fresh) {
          if (run.stopped || status.scanned >= run.settings.scanLimit) break;
          const key = profile.handle.toLowerCase();
          seen.add(key);
          status.scanned++;
          if (matches(profile, run.settings)) {
            scan.profiles.set(key, {
              handle: profile.handle, name: profile.name, bio: profile.bio, avatarUrl: profile.avatarUrl,
              verified: profile.verified, followsYou: profile.followsYou
            });
            scan.selected.add(key);
            scan.version++;
          }
        }
        status.message = `Scanning… ${status.scanned} profiles checked.`;
        if (run.stopped || status.scanned >= run.settings.scanLimit) break;
        window.scrollBy({ top: Math.max(600, window.innerHeight * .8), behavior: "auto" });
        await sleep(900);
        if (!fresh.length) idle++;
        if (idle >= 5) break;
      }
      scan.complete = true;
      status.phase = "ready";
      status.message = run.stopped ? "Scan stopped. Review the profiles found so far." :
        status.scanned >= run.settings.scanLimit ? "Scan limit reached. Review and select profiles." :
        "Scan complete. Review and select profiles before unfollowing.";
    } catch (error) {
      scan.complete = true;
      status.phase = "ready";
      status.message = error.message;
    } finally {
      job = null;
    }
  }

  async function runJob(run) {
    const seen = new Set();
    let emptyScrolls = 0;
    try {
      window.scrollTo({ top: 0, behavior: "auto" });
      await sleep(900);
      while (!run.stopped && status.unfollowed < run.selected.size) {
        if (location.pathname !== run.path || !isFollowingPage()) throw new Error("Page changed. Stopped.");
        const profiles = [...document.querySelectorAll(cellSelector)].map(profileFromCell).filter(Boolean);
        const fresh = profiles.filter((p) => !seen.has(p.handle.toLowerCase()));
        if (fresh.length) emptyScrolls = 0;
        for (const profile of fresh) {
          if (run.stopped || status.unfollowed >= run.selected.size) break;
          seen.add(profile.handle.toLowerCase());
          if (!run.selected.has(profile.handle.toLowerCase()) || !matches(profile, run.settings)) continue;
          update(`Checking @${profile.handle}…`);
          if (await unfollow(profile, run)) {
            status.unfollowed++;
            update(`Unfollowed @${profile.handle}.`);
            if (status.unfollowed < run.selected.size) {
              for (let i = 0; i < run.settings.delay * 10 && !run.stopped; i++) await sleep(100);
            }
          }
        }
        if (run.stopped || status.unfollowed >= run.selected.size) break;
        window.scrollBy({ top: Math.max(600, window.innerHeight * .8), behavior: "auto" });
        await sleep(900);
        if (!fresh.length) emptyScrolls++;
        if (emptyScrolls >= 5) break;
        update("Scanning more profiles…");
      }
      update(run.stopped ? "Stopped." : status.unfollowed >= run.selected.size ? "Selected profiles unfollowed." : "Finished searching for selected profiles.");
    } catch (error) {
      update(error.message);
    } finally {
      status.phase = "done";
      job = null;
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type === "GET_STATUS") {
      reply(response(message.settings || {}));
    } else if (message.type === "SCAN") {
      if (!isFollowingPage()) { reply({ error: "Open a profile’s Following page first." }); return; }
      if (job) { reply({ error: "A scan or unfollow run is already in progress." }); return; }
      const settings = message.settings;
      if (!validSettings(settings)) { reply({ error: "Invalid scan limit or pause." }); return; }
      scan = { path: location.pathname, key: filterKey(settings), profiles: new Map(), selected: new Set(), complete: false, version: 1 };
      status = { phase: "scanning", unfollowed: 0, scanned: 0, target: 0, message: "Scanning…" };
      job = { type: "scan", stopped: false, settings, path: location.pathname };
      reply(response(settings));
      void scanPage(job);
    } else if (message.type === "SELECT") {
      if (!scan?.complete || job || scan.path !== location.pathname || scan.key !== filterKey(message.settings || {})) {
        reply({ error: "Scan again before selecting profiles." }); return;
      }
      if (message.mode === "all") scan.selected = new Set(scan.profiles.keys());
      else if (message.mode === "none") scan.selected.clear();
      else {
        const key = String(message.handle || "").toLowerCase();
        if (!scan.profiles.has(key)) { reply({ error: "Profile is not in this scan." }); return; }
        if (message.selected) scan.selected.add(key);
        else scan.selected.delete(key);
      }
      scan.version++;
      reply(response(message.settings));
    } else if (message.type === "START") {
      const settings = message.settings;
      if (!isFollowingPage() || job || !validSettings(settings) || !scan?.complete ||
          scan.path !== location.pathname || scan.key !== filterKey(settings)) {
        reply({ error: "Complete a scan with the current scan limit and filters first." }); return;
      }
      if (!scan.selected.size) { reply({ error: "Select at least one profile." }); return; }
      job = { type: "unfollow", stopped: false, settings, path: location.pathname, selected: new Set(scan.selected) };
      status = { phase: "unfollowing", unfollowed: 0, scanned: status.scanned, target: scan.selected.size, message: "Starting selected profiles…" };
      reply(response(settings));
      void runJob(job);
    } else if (message.type === "STOP") {
      if (job) {
        job.stopped = true;
        update("Stopping…");
      }
      reply(response(message.settings || {}));
    }
  });
})();
