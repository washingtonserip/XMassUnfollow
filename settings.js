const XMassSettings = (() => {
  const defaults = { intervalMin: 1, intervalMax: 30, breakMinutes: 15, breakAfter: 30 };
  const fields = ["intervalMin", "intervalMax", "breakMinutes", "breakAfter", "scanLimit", "include", "exclude", "bioMode", "bioInclude", "bioExclude", "followersMin", "followersMax", "followingMin", "followingMax", "skipVerified", "skipFollowers"];

  function readForm(root = document) {
    const field = (id) => root.getElementById(id);
    const optionalCount = (id) => field(id).value === "" ? null : Number(field(id).value);
    return {
      ...Object.fromEntries(Object.keys(defaults).map((id) => [id, Number(field(id).value)])),
      scanLimit: Number(field("scanLimit").value),
      include: field("include").value.trim(),
      exclude: field("exclude").value.trim(),
      bioMode: field("bioMode").value,
      bioInclude: field("bioMode").value === "none" ? "" : field("bioInclude").value.trim(),
      bioExclude: field("bioMode").value === "none" ? "" : field("bioExclude").value.trim(),
      followersMin: optionalCount("followersMin"),
      followersMax: optionalCount("followersMax"),
      followingMin: optionalCount("followingMin"),
      followingMax: optionalCount("followingMax"),
      skipVerified: field("skipVerified").checked,
      skipFollowers: field("skipFollowers").checked
    };
  }

  function applyForm(settings, root = document) {
    if (!settings) return;
    for (const id of fields) {
      const value = id === "scanLimit" && settings.scanLimit === undefined ? settings.limit : (settings[id] === undefined ? defaults[id] : settings[id]);
      if (value === undefined) continue;
      const field = root.getElementById(id);
      if (field.type === "checkbox") field.checked = Boolean(value);
      else field.value = value === null ? "" : value;
    }
  }

  function countRangeError(settings) {
    const timing = { ...defaults, ...settings };
    for (const id of Object.keys(defaults)) {
      const max = id === "breakAfter" ? 5000 : 3600;
      if (!Number.isSafeInteger(timing[id]) || timing[id] < 1 || timing[id] > max) return `Enter a whole ${id === "breakAfter" ? "break frequency from 1 to 5000" : "timing value from 1 to 3600"}.`;
    }
    if (timing.intervalMin > timing.intervalMax) return "Interval: minimum exceeds maximum.";
    for (const value of [settings.followersMin, settings.followersMax, settings.followingMin, settings.followingMax]) {
      if (value !== null && (!Number.isSafeInteger(value) || value < 0)) return "Enter whole, nonnegative follower and following counts.";
    }
    if (settings.followersMin !== null && settings.followersMax !== null && settings.followersMin > settings.followersMax) return "Followers: minimum exceeds maximum.";
    if (settings.followingMin !== null && settings.followingMax !== null && settings.followingMin > settings.followingMax) return "Following: minimum exceeds maximum.";
    return "";
  }

  return { fields, readForm, applyForm, countRangeError };
})();
