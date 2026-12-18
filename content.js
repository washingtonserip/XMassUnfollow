(() => {
  const cellSelector = '[data-testid="UserCell"]';
  const handlePattern = /^\/[A-Za-z0-9_]{1,15}\/?$/;
  const reservedRoutes = new Set([
    "home", "explore", "notifications", "messages", "chat", "calls", "grok",
    "i", "search", "compose", "settings", "login", "signup", "logout",
    "tos", "privacy", "about", "jobs", "download", "premium", "lists",
    "bookmarks", "communities", "articles", "history", "subscriptions",
    "verified_followers", "followers", "following"
  ]);
  const confirmationDialogSelector = '[data-testid="confirmationSheetDialog"], [role="dialog"], [role="alertdialog"], [data-slot*="dialog"]';
  const bioReadVersion = 2;
  // X UI strings in English and Portuguese (pt-BR). Keep both languages in sync.
  const labels = {
    following: ["Following", "Seguindo"],
    unfollow: ["Unfollow", "Deixar de seguir"],
    follow: ["Follow", "Follow back", "Pending", "Requested", "Seguir", "Seguir de volta", "Pendente", "Solicitado"],
    followsYou: ["Follows you", "Segue você"],
    interface: ["Verified", "Subscribe", "Verificado", "Conta verificada", "Assinar", "Inscrever-se"],
    followedBy: ["Followed by", "Seguido por", "Seguida por"],
    counts: ["Following", "Followers", "Seguindo", "Seguidores"],
    confirm: ["Unfollow", "Confirm", "Deixar de seguir", "Confirmar"],
    cancel: ["Cancel", "Close", "Cancelar", "Fechar"]
  };
  const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const anyOf = (words) => words.map(escapeRegExp).join("|");
  const exactLabel = (words) => new RegExp(`^(?:${anyOf(words)})$`, "iu");
  const followingTextPattern = exactLabel([...labels.following, ...labels.unfollow]);
  const followingAriaPattern = new RegExp(`^(?:${anyOf([...labels.following, ...labels.unfollow])})\\s+@`, "iu");
  const followTextPattern = exactLabel(labels.follow);
  const followAriaPattern = new RegExp(`^(?:${anyOf(labels.follow)})\\s+@`, "iu");
  const followsYouPattern = exactLabel(labels.followsYou);
  const interfaceLabelPattern = exactLabel([...labels.following, ...labels.follow, ...labels.followsYou, ...labels.interface]);
  const followedByPattern = new RegExp(`^(?:${anyOf(labels.followedBy)})\\b`, "iu");
  const countLinePattern = new RegExp(`^[\\d.,]+\\s*(?:[kmb]|mil|mi|bi|万|億)?\\s*(?:${anyOf(labels.counts)})$`, "iu");
  const confirmPattern = exactLabel(labels.confirm);
  const cancelPattern = exactLabel(labels.cancel);
  const isInterfaceLabel = (line) => interfaceLabelPattern.test(line) || followedByPattern.test(line);
  let job = null;
  let cacheBusy = false;
  let scan = null;
  let status = { phase: "idle", unfollowed: 0, historyFailures: 0, scanned: 0, skippedCached: 0, unavailableCounts: 0, unavailableBios: 0, target: 0, message: "Scan the page to review profiles." };

  function logIssue(level, message, context = location.pathname, stack = "") {
    try {
      void chrome.runtime.sendMessage({ type: "DEBUG_LOG", level, source: "Following page", message, context, stack }).catch(() => {});
    } catch { /* The extension may be reloading while a run ends. */ }
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const randomIntervalSeconds = (settings = {}) => {
    const min = settings.intervalMin ?? 1;
    const max = settings.intervalMax ?? 30;
    return min + Math.floor(Math.random() * (max - min + 1));
  };
  const delayPlan = (completed, settings = {}) => [
    ...(completed > 0 && completed % (settings.breakAfter ?? 30) === 0 ? [{ kind: "break", seconds: (settings.breakMinutes ?? 15) * 60 }] : []),
    { kind: "random", seconds: randomIntervalSeconds(settings) }
  ];
  const isFollowingPage = () => /^\/[A-Za-z0-9_]{1,15}\/following\/?$/.test(location.pathname);

  async function pausePoint(run) {
    if (!run.pauseRequested) return;
    status.phase = "paused";
    update(`Paused. Unfollowed ${status.unfollowed} of ${status.target}.`);
    while (run.pauseRequested && !run.stopped) await sleep(200);
    if (!run.stopped) {
      status.phase = "unfollowing";
      update(`Resuming. Unfollowed ${status.unfollowed} of ${status.target}.`);
    }
  }

  async function waitForDelay(run, handle, delay, completed) {
    let deadline = Date.now() + delay.seconds * 1000;
    while (!run.stopped) {
      if (run.pauseRequested) {
        const pausedAt = Date.now();
        await pausePoint(run);
        deadline += Date.now() - pausedAt;
        if (run.stopped) break;
      }
      if (location.pathname !== run.path) throw new Error("Page changed. Stopped.");
      const remaining = Math.ceil((deadline - Date.now()) / 1000);
      if (remaining <= 0) break;
      if (delay.kind === "break") {
        const minutes = Math.floor(remaining / 60);
        const seconds = String(remaining % 60).padStart(2, "0");
        update(`${delay.seconds / 60}-minute break after ${completed} unfollows (${minutes}:${seconds} remaining)…`);
      } else {
        update(`Waiting ${remaining}s before @${handle}…`);
      }
      await sleep(Math.min(1000, Math.max(1, deadline - Date.now())));
    }
  }

  function cellAnchors(cell) {
    const all = [...(cell.querySelectorAll('a[href]') || [])];
    return all.length ? all : [...(cell.querySelectorAll('a[href^="/"]') || [])];
  }

  function anchorHandle(anchor) {
    try {
      const url = new URL(anchor.href, location.origin);
      if (url.origin !== location.origin && url.hostname !== "x.com" && url.hostname !== "www.x.com") return null;
      if (!handlePattern.test(url.pathname)) return null;
      const handle = url.pathname.split("/")[1];
      return reservedRoutes.has(handle.toLowerCase()) ? null : handle;
    } catch {
      return null;
    }
  }

  function profileAnchorFromCell(cell) {
    const candidates = cellAnchors(cell)
      .map((anchor) => ({ anchor, handle: anchorHandle(anchor) }))
      .filter((item) => item.handle);
    if (!candidates.length) return null;
    const handleAnchor = candidates.find(({ anchor, handle }) =>
      (anchor.textContent || "").trim().toLowerCase() === `@${handle.toLowerCase()}`
    );
    return (handleAnchor || candidates[0]).anchor;
  }

  function handleFromCell(cell) {
    const anchor = profileAnchorFromCell(cell);
    return anchor ? anchorHandle(anchor) : null;
  }

  function isFollowingButton(button) {
    const testId = button.getAttribute?.("data-testid") || "";
    const text = (button.textContent || "").trim();
    const aria = (button.getAttribute?.("aria-label") || "").trim();
    return testId.endsWith("-unfollow") || followingTextPattern.test(text) || followingAriaPattern.test(aria);
  }

  function isFollowActionButton(button) {
    const testId = button.getAttribute?.("data-testid") || "";
    const text = (button.textContent || "").trim();
    const aria = (button.getAttribute?.("aria-label") || "").trim();
    return isFollowingButton(button) || testId.endsWith("-follow") ||
      followTextPattern.test(text) || followAriaPattern.test(aria);
  }

  function userCells() {
    const legacy = [...document.querySelectorAll(cellSelector)];
    if (legacy.length) return legacy;
    const root = document.querySelector?.('main, [role="main"]') || document.body || document;
    const isExcluded = (node) => Boolean(node?.closest?.('aside, [role="complementary"], nav, header, footer, [role="dialog"], [role="alertdialog"], [data-base-ui-portal], [data-testid*="HoverCard"]'));
    const allButtons = [...(root.querySelectorAll?.('button, [role="button"]') || [])].filter((btn) => !isExcluded(btn));
    const followingButtons = allButtons.filter(isFollowingButton);
    if (!followingButtons.length) return [];
    const followActionButtons = allButtons.filter(isFollowActionButton);
    const isBoundary = (node) => {
      if (!node || node === root || node === document.body || node === document.documentElement) return true;
      const role = node.getAttribute?.("role") || "";
      if (["main", "list", "feed", "region", "tablist"].includes(role)) return true;
      const tag = (node.tagName || "").toUpperCase();
      return ["MAIN", "SECTION", "NAV", "HEADER", "ASIDE", "BODY", "HTML"].includes(tag);
    };
    const hasHeaderControls = (node) => Boolean(node.querySelector?.('[role="tablist"], [role="tab"], h1, h2'));
    const cells = [];
    const seenCells = new Set();
    for (const btn of followingButtons) {
      let row = null;
      let node = btn.parentElement;
      while (node && !isBoundary(node)) {
        if (followActionButtons.filter((other) => node.contains(other)).length > 1) break;
        if (hasHeaderControls(node)) break;
        if (profileAnchorFromCell(node)) row = node;
        node = node.parentElement;
      }
      if (row && !seenCells.has(row)) {
        seenCells.add(row);
        cells.push(row);
      }
    }
    return cells;
  }

  function findScrollContainer() {
    const probe = userCells()[0] || document.querySelector?.('main, [role="main"]');
    let node = probe;
    while (node && node !== document.body && node !== document.documentElement) {
      const overflowY = typeof getComputedStyle === "function" ? getComputedStyle(node).overflowY : "";
      if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight + 20) {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }

  function scrollFeedBy(delta) {
    const before = window.scrollY;
    window.scrollBy({ top: delta, behavior: "auto" });
    if (typeof window.scrollY === "number" && window.scrollY !== before) return;
    const container = findScrollContainer();
    if (container) {
      if (typeof container.scrollBy === "function") container.scrollBy({ top: delta, behavior: "auto" });
      else container.scrollTop += delta;
    }
  }

  function scrollFeedToTop() {
    window.scrollTo({ top: 0, behavior: "auto" });
    const container = findScrollContainer();
    if (container) {
      if (typeof container.scrollTo === "function") container.scrollTo({ top: 0, behavior: "auto" });
      else container.scrollTop = 0;
    }
  }

  function profileFromCell(cell) {
    const anchor = profileAnchorFromCell(cell);
    if (!anchor) return null;
    const handle = anchorHandle(anchor) || new URL(anchor.href, location.origin).pathname.split("/")[1];
    const lines = (cell.innerText || "").split(/\n+/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
    const handleLabel = `@${handle}`.toLowerCase();
    const handleIndex = lines.findIndex((line) => {
      const lower = line.toLowerCase();
      return lower.startsWith(handleLabel) && (lower.length === handleLabel.length || !/[a-z0-9_]/i.test(lower[handleLabel.length]));
    });
    const visibleName = handleIndex > 0 ? lines.slice(0, handleIndex).filter((line) => !isInterfaceLabel(line)).at(-1) : "";
    const visibleBio = handleIndex >= 0 ? lines.slice(handleIndex + 1).filter((line) => !isInterfaceLabel(line)).join(" ") : "";
    const nameBlock = cell.querySelector('[data-testid="User-Name"]');
    const name = visibleName || (nameBlock?.innerText || anchor.innerText || handle).split("\n")[0].trim();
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
    const explicitBioText = (explicitBio?.innerText || explicitBio?.textContent || "").replace(/\s+/g, " ").trim();
    const bioNode = [...cell.querySelectorAll('[dir="auto"]')].find((node) => {
      if (nameBlock?.contains(node) || node.closest('button, [role="button"]')) return false;
      const value = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
      return value && value !== name && value !== handle && value !== `@${handle}` && !isInterfaceLabel(value);
    });
    const bio = explicitBioText || visibleBio || (bioNode?.innerText || bioNode?.textContent || "").replace(/\s+/g, " ").trim();
    const verified = Boolean(
      cell.querySelector('[data-testid="icon-verified"], [aria-label="Verified account"], [aria-label*="Verified" i], [aria-label*="verificad" i], svg[aria-label*="verified" i]') ||
      [...(cell.querySelectorAll("svg title") || [])].some((title) => /verified|verificad/i.test(title.textContent || ""))
    );
    const followsYou = [...(cell.querySelectorAll("span, div") || [])].some((el) => followsYouPattern.test((el.textContent || "").trim())) ||
      lines.some((line) => followsYouPattern.test(line));
    return { handle, name, bio, bioChecked: Boolean(bio), avatarUrl, verified, followsYou, followersCount: null, followingCount: null, followersLabel: "", followingLabel: "", cell };
  }

  function extractHoverBioText(card, handle) {
    const explicit = card.querySelector('[data-testid="UserDescription"], [data-testid="UserBio"]');
    const explicitText = (explicit?.innerText || explicit?.textContent || "").replace(/\s+/g, " ").trim();
    if (explicitText) return explicitText;
    const lines = (card.innerText || "").split(/\n+/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
    const handleLabel = `@${handle}`.toLowerCase();
    const handleIndex = lines.findIndex((line) => line.toLowerCase() === handleLabel);
    if (handleIndex < 0) return "";
    const isMeta = (line) => isInterfaceLabel(line) || countLinePattern.test(line);
    return lines.slice(handleIndex + 1).filter((line) => !isMeta(line)).join(" ");
  }

  async function readHoverBio(profile, run) {
    const anchors = cellAnchors(profile.cell).filter((anchor) => {
      try { return new URL(anchor.href, location.origin).pathname.toLowerCase() === `/${profile.handle.toLowerCase()}`; }
      catch { return false; }
    });
    const anchor = anchors.find((item) => item.closest?.('[data-testid="User-Name"]')) || anchors[0];
    if (!anchor) return null;
    const hoverCards = () => [...document.querySelectorAll('[data-testid*="HoverCard"], [data-base-ui-portal] > *, [data-slot*="hover"], [data-slot*="popover"], [role="dialog"]')];
    const cardForProfile = () => hoverCards().find((card) => {
      if (card.contains?.(profile.cell) || profile.cell.contains?.(card)) return false;
      return cellAnchors(card).some((link) => {
        try { return new URL(link.href, location.origin).pathname.toLowerCase() === `/${profile.handle.toLowerCase()}`; }
        catch { return false; }
      });
    });
    try {
      anchor.scrollIntoView?.({ block: "nearest", behavior: "instant" });
      if (typeof PointerEvent === "function") {
        anchor.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
      }
      anchor.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
      let cardSeenAt = 0;
      for (let i = 0; i < 24; i++) {
        if (run.stopped || location.pathname !== run.path) return null;
        const card = cardForProfile();
        if (card) {
          const text = extractHoverBioText(card, profile.handle);
          if (text) return text;
          if (!cardSeenAt) cardSeenAt = Date.now();
          if (Date.now() - cardSeenAt >= 900) return "";
        }
        await sleep(100);
      }
      logIssue("warning", "Could not load profile hover card; bio remains unknown.", `@${profile.handle}`);
      return null;
    } finally {
      anchor.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
      if (typeof PointerEvent === "function") {
        anchor.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
      }
    }
  }

  function parseDisplayedCount(label) {
    const compact = label.replace(/\s+/gu, "").toLowerCase();
    const match = compact.match(/^([\d.,]+)(.*)$/u);
    if (!match) return null;
    const [, digits, unit] = match;
    if (!unit) {
      const value = Number(digits.replace(/[.,]/g, ""));
      return Number.isFinite(value) ? value : null;
    }
    const multiplier = { k: 1e3, mil: 1e3, m: 1e6, mi: 1e6, b: 1e9, bi: 1e9, 万: 1e4, 億: 1e8 }[unit];
    if (!multiplier) return null;
    const value = Number(digits.replace(",", "."));
    return Number.isFinite(value) ? Math.round(value * multiplier) : null;
  }

  async function readProfileDetails(handle) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(new URL(`/${handle}`, location.origin), { credentials: "same-origin", signal: controller.signal });
      if (!response.ok) {
        logIssue("warning", `Could not load profile details (HTTP ${response.status}).`, `@${handle}`);
        return null;
      }
      const doc = new DOMParser().parseFromString(await response.text(), "text/html");
      const links = [...doc.querySelectorAll('a[href]')];
      const linkFor = (suffix) => links.find((link) => {
        try { return new URL(link.href, response.url).pathname.toLowerCase() === `/${handle.toLowerCase()}/${suffix}`; }
        catch { return false; }
      });
      const following = linkFor("following");
      const followers = linkFor("followers") || linkFor("verified_followers");
      const countFromLink = (link) => {
        const spanText = link?.querySelector("span")?.textContent?.trim();
        if (spanText && /\d/.test(spanText)) return spanText;
        const match = (link?.textContent || "").trim().match(/^([\d.,]+\s*(?:[kmb]|mil|mi|bi|万|億)?)\b/iu);
        return match ? match[1] : "";
      };
      const followingLabel = countFromLink(following);
      const followersLabel = countFromLink(followers);
      if (!followingLabel || !followersLabel) logIssue("warning", "Follower or following count was unavailable.", `@${handle}`);
      const name = doc.querySelector("main h1")?.textContent?.trim() || handle;
      const bio = (doc.querySelector('[data-testid="UserDescription"], main [dir="auto"].whitespace-pre-wrap')?.textContent || "").replace(/\s+/g, " ").trim();
      const avatar = links.find((link) => {
        try { return new URL(link.href, response.url).pathname.toLowerCase() === `/${handle.toLowerCase()}/photo`; }
        catch { return false; }
      })?.querySelector("img") || doc.querySelector('[data-testid="UserAvatar"] img');
      let avatarUrl = "";
      try {
        const url = new URL(avatar?.src || "", response.url);
        if (url.protocol === "https:" && url.hostname.endsWith(".twimg.com")) avatarUrl = url.href;
      } catch { /* Leave the avatar empty when X provides no image. */ }
      return {
        followersCount: parseDisplayedCount(followersLabel), followingCount: parseDisplayedCount(followingLabel),
        followersLabel, followingLabel, name, bio, avatarUrl
      };
    } catch (error) {
      logIssue("warning", `Could not read profile details: ${error.message}`, `@${handle}`);
      return null;
    }
    finally { clearTimeout(timeout); }
  }

  function followingButton(cell) {
    return [...cell.querySelectorAll('button, [role="button"]')].find(isFollowingButton);
  }

  function matches(profile, settings) {
    if (!followingButton(profile.cell)) return false;
    const haystack = `${profile.name} @${profile.handle}`.toLocaleLowerCase();
    if (settings.include && !haystack.includes(settings.include.toLocaleLowerCase())) return false;
    if (settings.exclude && haystack.includes(settings.exclude.toLocaleLowerCase())) return false;
    const bio = profile.bio.toLocaleLowerCase();
    if (settings.bioMode === "has" && !bio) return false;
    if (settings.bioMode === "none" && (!profile.bioChecked || bio)) return false;
    if ((settings.bioInclude || settings.bioExclude) && !profile.bioChecked) return false;
    if (settings.bioInclude && !bio.includes(settings.bioInclude.toLocaleLowerCase())) return false;
    if (settings.bioExclude && bio.includes(settings.bioExclude.toLocaleLowerCase())) return false;
    if (settings.followersMin != null && (profile.followersCount == null || profile.followersCount < settings.followersMin)) return false;
    if (settings.followersMax != null && (profile.followersCount == null || profile.followersCount > settings.followersMax)) return false;
    if (settings.followingMin != null && (profile.followingCount == null || profile.followingCount < settings.followingMin)) return false;
    if (settings.followingMax != null && (profile.followingCount == null || profile.followingCount > settings.followingMax)) return false;
    if (settings.skipVerified && profile.verified) return false;
    if (settings.skipFollowers && profile.followsYou) return false;
    return true;
  }

  function filterKey(settings) {
    return JSON.stringify([settings.scanLimit, (settings.include || "").trim().toLocaleLowerCase(),
      (settings.exclude || "").trim().toLocaleLowerCase(),
      settings.bioMode || "any", (settings.bioInclude || "").trim().toLocaleLowerCase(),
      (settings.bioExclude || "").trim().toLocaleLowerCase(),
      settings.followersMin ?? null, settings.followersMax ?? null,
      settings.followingMin ?? null, settings.followingMax ?? null,
      Boolean(settings.skipVerified), Boolean(settings.skipFollowers)]);
  }

  function cacheKey(path) {
    return `scanHistory:v1:${path.split("/")[1].toLowerCase()}`;
  }

  function cacheRecord(profile) {
    return {
      handle: profile.handle, name: profile.name || profile.handle,
      bio: profile.bio || "", bioChecked: Boolean(profile.bioChecked || profile.bio), bioReadVersion, avatarUrl: profile.avatarUrl || "",
      followersCount: profile.followersCount ?? null, followingCount: profile.followingCount ?? null,
      followersLabel: profile.followersLabel || "", followingLabel: profile.followingLabel || "",
      detailsChecked: Boolean(profile.detailsChecked ?? (profile.followersCount != null && profile.followingCount != null))
    };
  }

  async function cachedEntries(path) {
    const key = cacheKey(path);
    const saved = await chrome.storage.local.get(key);
    const entries = new Map();
    for (const item of Array.isArray(saved[key]) ? saved[key] : []) {
      const handle = typeof item === "string" ? item : item?.handle;
      if (typeof handle !== "string" || !/^[A-Za-z0-9_]{1,15}$/.test(handle)) continue;
      const oldEmptyBio = typeof item !== "string" && !item.bio && (item.bioReadVersion || 0) < bioReadVersion;
      entries.set(handle.toLowerCase(), cacheRecord(typeof item === "string" ? { handle } :
        { ...item, bioChecked: oldEmptyBio ? false : item.bioChecked }));
    }
    return entries;
  }

  function needsEnrichment(entry) {
    return !entry.detailsChecked || !entry.bioChecked;
  }

  function cacheResponse(entries) {
    return { cache: { owner: location.pathname.split("/")[1], entries: [...entries.values()],
      missing: [...entries.values()].filter(needsEnrichment).length,
      busy: Boolean(job || cacheBusy), enriching: job?.type === "enrich", progress: job?.type === "enrich" ? job.progress : null } };
  }

  function publicScan(settings) {
    const activeRun = job?.type === "unfollow" && !job.stopped && scan?.path === job.path;
    const valid = scan && scan.path === location.pathname && (scan.key === filterKey(settings) || activeRun);
    return {
      valid: Boolean(valid),
      complete: Boolean(valid && scan.complete),
      version: valid ? scan.version : 0,
      profiles: valid ? [...scan.profiles.values()].map((p) => ({ ...p, selected: scan.selected.has(p.handle.toLowerCase()) })) : []
    };
  }

  function response(settings) {
    return { isFollowing: isFollowingPage(), status: { ...status }, scan: publicScan(settings), capabilities: { unfollowHistory: 1, bioReadVersion, configurableTiming: 1, randomInterval: 1, longBreak: 1, scanNewOnly: 1, pauseResume: 1, structuralCells: 1 } };
  }

  function validSettings(settings) {
    const validCount = (value) => value == null || (Number.isSafeInteger(value) && value >= 0);
    const timing = { intervalMin: 1, intervalMax: 30, breakMinutes: 15, breakAfter: 30, ...settings };
    const validTiming = ["intervalMin", "intervalMax", "breakMinutes", "breakAfter"].every((id) =>
      Number.isSafeInteger(timing[id]) && timing[id] >= 1 && timing[id] <= (id === "breakAfter" ? 5000 : 3600)) && timing.intervalMin <= timing.intervalMax;
    return settings && validTiming && Number.isInteger(settings.scanLimit) && settings.scanLimit >= 1 && settings.scanLimit <= 500 &&
      [undefined, "any", "has", "none"].includes(settings.bioMode) &&
      [settings.followersMin, settings.followersMax, settings.followingMin, settings.followingMax].every(validCount) &&
      (settings.followersMin == null || settings.followersMax == null || settings.followersMin <= settings.followersMax) &&
      (settings.followingMin == null || settings.followingMax == null || settings.followingMin <= settings.followingMax);
  }

  function update(message) {
    status = { ...status, message };
  }

  const normalizedText = (node) => (node?.textContent || "").replace(/\s+/g, " ").trim();
  const hoverCardSelector = '[data-testid*="HoverCard"], [data-slot*="hover-card"], [data-slot*="preview-card"]';

  function labelledButton(dialog, pattern) {
    const buttons = [...dialog.querySelectorAll('button, [role="button"]')];
    const direct = buttons.find((button) => pattern.test(normalizedText(button)));
    if (direct) return direct;
    // Some X builds render the label in a span inside a clickable element without a button role.
    const label = [...dialog.querySelectorAll("span, div")].find((node) => pattern.test(normalizedText(node)));
    return label ? (label.closest?.('button, [role="button"], [tabindex]') || label) : null;
  }

  function confirmationButton(dialog) {
    if (!dialog) return null;
    return dialog.querySelector('[data-testid="confirmationSheetConfirm"]') || labelledButton(dialog, confirmPattern);
  }

  function cancelConfirmationButton(dialog) {
    if (!dialog) return null;
    return dialog.querySelector('[data-testid="confirmationSheetCancel"]') || labelledButton(dialog, cancelPattern);
  }

  // Innermost dialogs first so an outer layer never hides the real popup; hover cards are never confirmations.
  function confirmationDialogs() {
    const dialogs = [...document.querySelectorAll(confirmationDialogSelector)]
      .filter((item) => !item.closest?.(hoverCardSelector));
    return dialogs.filter((item) => !dialogs.some((other) => other !== item && item.contains?.(other) && confirmationButton(other)))
      .sort((a, b) => Number(b.getAttribute?.("data-testid") === "confirmationSheetDialog") -
        Number(a.getAttribute?.("data-testid") === "confirmationSheetDialog"));
  }

  function mentionsProfile(dialog, handle, name) {
    const text = normalizedText(dialog).toLowerCase();
    const lowerHandle = `@${handle.toLowerCase()}`;
    const at = text.indexOf(lowerHandle);
    const handleHit = at >= 0 && !/[a-z0-9_]/i.test(text[at + lowerHandle.length] || "");
    const lowerName = name.replace(/\s+/g, " ").trim().toLowerCase();
    return handleHit || (lowerName.length >= 2 &&
      labels.unfollow.some((word) => text.includes(`${word.toLowerCase()} ${lowerName}`)));
  }

  async function waitForConfirmation(handle, run, name = "") {
    for (let i = 0; i < 30; i++) {
      if (run.stopped) return null;
      for (const dialog of confirmationDialogs()) {
        if (!mentionsProfile(dialog, handle, name)) continue;
        const button = confirmationButton(dialog);
        if (button) return button;
      }
      await sleep(100);
    }
    const seen = confirmationDialogs().slice(0, 3).map((dialog) => {
      const buttons = [...dialog.querySelectorAll('button, [role="button"]')].map((b) => JSON.stringify(normalizedText(b))).join(", ");
      return `"${normalizedText(dialog).slice(0, 120)}" buttons: [${buttons}]`;
    });
    logIssue("warning", `No confirmation button found for @${handle}. Dialogs seen: ${seen.join(" | ") || "none"}`, `@${handle}`);
    return null;
  }

  function dismissConfirmation() {
    for (const dialog of confirmationDialogs()) {
      const cancel = cancelConfirmationButton(dialog);
      if (cancel) {
        cancel.click();
        return;
      }
    }
  }

  async function waitForUnfollow(handle) {
    for (let i = 0; i < 40; i++) {
      const cell = userCells()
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
    const confirmButton = await waitForConfirmation(profile.handle, run, profile.name);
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
      const storageKey = cacheKey(run.path);
      const cached = await cachedEntries(run.path);
      while (!run.stopped) {
        if (location.pathname !== run.path) throw new Error("Page changed. Scan stopped.");
        const fresh = userCells()
          .map((cell) => ({ cell, handle: handleFromCell(cell) }))
          .filter((p) => p.handle && !seen.has(p.handle.toLowerCase()));
        if (fresh.length) idle = 0;
        let cacheChanged = false;
        for (const entry of fresh) {
          if (run.stopped || status.scanned >= run.settings.scanLimit) break;
          const key = entry.handle.toLowerCase();
          seen.add(key);
          if (cached.has(key)) {
            status.skippedCached++;
            continue;
          }
          const profile = profileFromCell(entry.cell);
          if (!profile) continue;
          if (!profile.bioChecked) {
            status.message = `Reading bio for @${profile.handle}…`;
            const bio = await readHoverBio(profile, run);
            if (bio !== null) {
              profile.bio = bio;
              profile.bioChecked = true;
            }
          }
          const refreshedCard = profileFromCell(entry.cell);
          if (refreshedCard?.bio) {
            profile.name = refreshedCard.name;
            profile.bio = refreshedCard.bio;
            profile.bioChecked = true;
          }
          status.message = `Reading profile details for @${profile.handle}…`;
          const details = await readProfileDetails(profile.handle);
          if (details) Object.assign(profile, {
            name: profile.name || details.name, bio: profile.bio || details.bio,
            bioChecked: Boolean(profile.bioChecked || details.bio),
            avatarUrl: profile.avatarUrl || details.avatarUrl,
            followersCount: details.followersCount ?? profile.followersCount,
            followingCount: details.followingCount ?? profile.followingCount,
            followersLabel: details.followersLabel || profile.followersLabel,
            followingLabel: details.followingLabel || profile.followingLabel,
            detailsChecked: (details.followersCount ?? profile.followersCount) != null &&
              (details.followingCount ?? profile.followingCount) != null
          });
          if (run.stopped) break;
          await sleep(250);
          if (run.stopped) break;
          status.scanned++;
          const missingFollowers = (run.settings.followersMin != null || run.settings.followersMax != null) && profile.followersCount == null;
          const missingFollowing = (run.settings.followingMin != null || run.settings.followingMax != null) && profile.followingCount == null;
          if (missingFollowers || missingFollowing) status.unavailableCounts++;
          if (!profile.bioChecked) status.unavailableBios++;
          const record = cacheRecord(profile);
          cached.set(key, record);
          cacheChanged = true;
          if (!missingFollowers && !missingFollowing && matches(profile, run.settings)) {
            scan.profiles.set(key, {
              handle: profile.handle, name: profile.name, bio: profile.bio, bioChecked: profile.bioChecked, avatarUrl: profile.avatarUrl,
              verified: profile.verified, followsYou: profile.followsYou,
              followersCount: profile.followersCount, followingCount: profile.followingCount,
              followersLabel: profile.followersLabel, followingLabel: profile.followingLabel
            });
            scan.selected.add(key);
            scan.version++;
          }
        }
        if (cacheChanged) await chrome.storage.local.set({ [storageKey]: [...cached.values()] });
        status.message = `Scanning… ${status.scanned} new profiles checked; ${status.skippedCached} cached profiles skipped${status.unavailableCounts ? `; ${status.unavailableCounts} counts unavailable` : ""}${status.unavailableBios ? `; ${status.unavailableBios} bios unavailable` : ""}.`;
        if (run.stopped || status.scanned >= run.settings.scanLimit) break;
        scrollFeedBy(Math.max(600, window.innerHeight * .8));
        await sleep(900);
        if (!fresh.length) idle++;
        if (idle >= 5) break;
      }
      scan.complete = true;
      status.phase = "ready";
      const scanSummary = `${status.scanned} new profile${status.scanned === 1 ? "" : "s"} checked; ${status.skippedCached} cached skipped.`;
      status.message = run.stopped ? "Scan stopped. Review the profiles found so far." :
        status.scanned > 0 && status.unavailableCounts === status.scanned ? "Could not read required follower or following counts. Remove those profiles from the cache to retry them." :
        scan.profiles.size === 0 && status.unavailableBios > 0 && (run.settings.bioMode !== "any" || run.settings.bioInclude || run.settings.bioExclude) ? "Could not read bios for some profiles. Try scanning the Following page again." :
        scan.profiles.size === 0 && status.scanned > 0 ? "No new profiles matched these filters. Adjust filters and scan again." :
        status.scanned >= run.settings.scanLimit ? "Scan limit reached. Review and select profiles." :
        status.scanned === 0 ? "No new profiles found on this Following page." :
        "Scan complete. Review and select profiles before unfollowing.";
      status.message = `${status.message} ${scanSummary}`;
    } catch (error) {
      scan.complete = true;
      status.phase = "ready";
      status.message = error.message;
      logIssue("error", error.message, "Scanning Following page", error.stack);
    } finally {
      job = null;
    }
  }

  async function enrichCache(run) {
    try {
      const entries = await cachedEntries(run.path);
      const missing = [...entries.entries()].filter(([, entry]) => needsEnrichment(entry));
      run.progress.total = missing.length;
      for (const [key, entry] of missing) {
        if (run.stopped || location.pathname !== run.path) break;
        status.message = `Loading details for @${entry.handle}…`;
        const cell = userCells().find((item) => handleFromCell(item)?.toLowerCase() === key);
        if (cell && !entry.bioChecked) {
          const bio = await readHoverBio({ ...entry, cell }, run);
          if (bio !== null) {
            entry.bio = bio;
            entry.bioChecked = true;
          }
        }
        const details = await readProfileDetails(entry.handle);
        if (details) {
          entries.set(key, cacheRecord({ ...entry,
            name: details.name || entry.name, bio: details.bio || entry.bio,
            bioChecked: Boolean(entry.bioChecked || details.bio),
            avatarUrl: details.avatarUrl || entry.avatarUrl,
            followersCount: details.followersCount ?? entry.followersCount,
            followingCount: details.followingCount ?? entry.followingCount,
            followersLabel: details.followersLabel || entry.followersLabel,
            followingLabel: details.followingLabel || entry.followingLabel,
            detailsChecked: details.followersCount != null && details.followingCount != null
          }));
          await chrome.storage.local.set({ [cacheKey(run.path)]: [...entries.values()] });
        } else if (entry.bioChecked) {
          entries.set(key, cacheRecord(entry));
          await chrome.storage.local.set({ [cacheKey(run.path)]: [...entries.values()] });
        }
        run.progress.done++;
        if (!run.stopped) await sleep(300);
      }
      status.message = run.stopped ? "Stopped loading cache details." :
        run.progress.done < run.progress.total ? "Page changed. Stopped loading cache details." :
        `Checked details for ${run.progress.done} cached profiles.`;
      if (!run.stopped && run.progress.done < run.progress.total) {
        logIssue("warning", "Page changed while loading cache details.", run.path);
      }
    } catch (error) {
      status.message = `Could not load cache details: ${error.message}`;
      logIssue("error", error.message, "Loading cache details", error.stack);
    } finally {
      status.phase = run.previousPhase;
      job = null;
    }
  }

  async function runJob(run) {
    const seen = new Set();
    let emptyScrolls = 0;
    let waitBeforeNext = false;
    try {
      scrollFeedToTop();
      await sleep(900);
      while (!run.stopped && status.unfollowed < run.selected.size) {
        await pausePoint(run);
        if (run.stopped) break;
        if (location.pathname !== run.path || !isFollowingPage()) throw new Error("Page changed. Stopped.");
        const profiles = userCells().map(profileFromCell).filter(Boolean);
        const fresh = profiles.filter((p) => !seen.has(p.handle.toLowerCase()));
        if (fresh.length) emptyScrolls = 0;
        for (const profile of fresh) {
          await pausePoint(run);
          if (run.stopped || status.unfollowed >= run.selected.size) break;
          const key = profile.handle.toLowerCase();
          seen.add(key);
          if (!run.selected.has(key)) continue;
          const scannedProfile = scan.profiles.get(key);
          if (!scannedProfile || !matches({ ...scannedProfile, cell: profile.cell,
            verified: profile.verified, followsYou: profile.followsYou }, run.settings)) continue;
          if (waitBeforeNext) {
            for (const delay of delayPlan(status.unfollowed, run.settings)) {
              await waitForDelay(run, profile.handle, delay, status.unfollowed);
              if (run.stopped) break;
            }
            waitBeforeNext = false;
            if (run.stopped) break;
          }
          await pausePoint(run);
          if (run.stopped) break;
          update(`Checking @${profile.handle}…`);
          if (await unfollow(profile, run)) {
            status.unfollowed++;
            waitBeforeNext = true;
            update(`Unfollowed @${profile.handle}.`);
            let historyError = null;
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                const saved = await chrome.runtime.sendMessage({ type: "RECORD_UNFOLLOW",
                  id: `${run.id}:${key}`, owner: run.path.split("/")[1], handle: profile.handle,
                  name: scannedProfile.name || profile.name,
                  bio: scannedProfile.bio || profile.bio,
                  bioChecked: Boolean(scannedProfile.bioChecked || profile.bioChecked),
                  avatarUrl: scannedProfile.avatarUrl || profile.avatarUrl });
                if (!saved?.ok) throw new Error(saved?.error || "No confirmation from the history store.");
                historyError = null;
                break;
              } catch (error) {
                historyError = error;
                if (attempt < 2) await sleep(200);
              }
            }
            if (historyError) {
              status.historyFailures++;
              logIssue("warning", `Unfollowed @${profile.handle}, but history could not be saved: ${historyError.message}`, `@${profile.handle}`);
            }
          }
        }
        if (run.stopped || status.unfollowed >= run.selected.size) break;
        scrollFeedBy(Math.max(600, window.innerHeight * .8));
        await sleep(900);
        await pausePoint(run);
        if (run.stopped) break;
        if (!fresh.length) emptyScrolls++;
        if (emptyScrolls >= 5) break;
        update("Scanning more profiles…");
      }
      update((run.stopped ? "Stopped." : status.unfollowed >= run.selected.size ? "Selected profiles unfollowed." : "Finished searching for selected profiles.") +
        (status.historyFailures ? ` ${status.historyFailures} history ${status.historyFailures === 1 ? "entry" : "entries"} could not be saved; check Debug.` : ""));
      if (!run.stopped && status.unfollowed < run.selected.size) {
        logIssue("warning", `Found ${status.unfollowed} of ${run.selected.size} selected profiles to unfollow.`, run.path);
      }
    } catch (error) {
      update(error.message);
      logIssue("error", error.message, "Unfollowing selected profiles", error.stack);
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
      if (job || cacheBusy) { reply({ error: "A scan or cache update is already in progress." }); return; }
      const settings = message.settings;
      if (!validSettings(settings)) { reply({ error: "Invalid scan settings." }); return; }
      scan = { path: location.pathname, key: filterKey(settings), profiles: new Map(), selected: new Set(), complete: false, version: 1 };
      status = { phase: "scanning", unfollowed: 0, historyFailures: 0, scanned: 0, skippedCached: 0, unavailableCounts: 0, unavailableBios: 0, target: 0, message: "Scanning…" };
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
      if (!isFollowingPage() || job || cacheBusy || !validSettings(settings) || !scan?.complete ||
          scan.path !== location.pathname || scan.key !== filterKey(settings)) {
        reply({ error: "Complete a scan with the current scan limit and filters first." }); return;
      }
      if (!scan.selected.size) { reply({ error: "Select at least one profile." }); return; }
      job = { type: "unfollow", id: crypto.randomUUID(), stopped: false, pauseRequested: false,
        settings, path: location.pathname, selected: new Set(scan.selected) };
      status = { phase: "unfollowing", unfollowed: 0, historyFailures: 0, scanned: status.scanned, skippedCached: status.skippedCached, unavailableCounts: status.unavailableCounts, unavailableBios: status.unavailableBios, target: scan.selected.size, message: "Starting selected profiles…" };
      reply(response(settings));
      void runJob(job);
    } else if (message.type === "GET_CACHE") {
      if (!isFollowingPage()) { reply({ error: "Open a profile’s Following page first." }); return; }
      cachedEntries(location.pathname).then((entries) => reply(cacheResponse(entries)))
        .catch((error) => reply({ error: `Could not read scan history: ${error.message}` }));
      return true;
    } else if (message.type === "ENRICH_CACHE") {
      if (!isFollowingPage()) { reply({ error: "Open a profile’s Following page first." }); return; }
      if (job || cacheBusy) { reply({ error: "Wait for the current run before loading cache details." }); return; }
      job = { type: "enrich", stopped: false, path: location.pathname,
        previousPhase: status.phase, progress: { done: 0, total: 0 } };
      status.phase = "enriching";
      status.message = "Loading cached profile details…";
      reply({ started: true });
      void enrichCache(job);
    } else if (message.type === "REMOVE_CACHED") {
      if (!isFollowingPage()) { reply({ error: "Open a profile’s Following page first." }); return; }
      if (job || cacheBusy) { reply({ error: "Wait for the current run before editing scan history." }); return; }
      const handle = String(message.handle || "").toLowerCase();
      if (!/^[a-z0-9_]{1,15}$/.test(handle)) { reply({ error: "Invalid profile handle." }); return; }
      cacheBusy = true;
      const path = location.pathname;
      cachedEntries(path).then(async (entries) => {
        entries.delete(handle);
        if (entries.size) await chrome.storage.local.set({ [cacheKey(path)]: [...entries.values()] });
        else await chrome.storage.local.remove(cacheKey(path));
        cacheBusy = false;
        reply(cacheResponse(entries));
      }).catch((error) => reply({ error: `Could not remove cached profile: ${error.message}` }))
        .finally(() => { cacheBusy = false; });
      return true;
    } else if (message.type === "CLEAR_CACHE") {
      if (!isFollowingPage()) { reply({ error: "Open a profile’s Following page first." }); return; }
      if (job || cacheBusy) { reply({ error: "Stop the current run before resetting scan history." }); return; }
      cacheBusy = true;
      chrome.storage.local.remove(cacheKey(location.pathname)).then(() => {
        update("Scan history reset for this Following page. Start a new scan to check earlier profiles.");
        reply(response(message.settings || {}));
      }).catch((error) => reply({ error: `Could not reset scan history: ${error.message}` }))
        .finally(() => { cacheBusy = false; });
      return true;
    } else if (message.type === "PAUSE") {
      if (job?.type !== "unfollow" || job.stopped) { reply({ error: "No unfollow run is active." }); return; }
      if (!job.pauseRequested) {
        job.pauseRequested = true;
        status.phase = "pausing";
        update(`Pausing after the current action… Unfollowed ${status.unfollowed} of ${status.target}.`);
      }
      reply(response(message.settings || {}));
    } else if (message.type === "RESUME") {
      if (job?.type !== "unfollow" || job.stopped || !job.pauseRequested) { reply({ error: "No paused unfollow run to resume." }); return; }
      if (location.pathname !== job.path) { reply({ error: "Return to the original Following page before resuming." }); return; }
      job.pauseRequested = false;
      status.phase = "unfollowing";
      update(`Resuming. Unfollowed ${status.unfollowed} of ${status.target}.`);
      reply(response(message.settings || {}));
    } else if (message.type === "STOP") {
      if (job) {
        job.stopped = true;
        if (job.type === "unfollow") status.phase = "stopping";
        update("Stopping…");
      }
      reply(response(message.settings || {}));
    }
  });
})();
