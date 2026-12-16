const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadSettings() {
  const source = fs.readFileSync(path.join(__dirname, "../settings.js"), "utf8");
  const context = {};
  vm.runInNewContext(`${source}\nglobalThis.settingsApi = XMassSettings;`, context);
  return context.settingsApi;
}

test("popup and full page share the same complete settings record", () => {
  const api = loadSettings();
  const elements = Object.fromEntries(api.fields.map((id) => [id, {
    type: id.startsWith("skip") ? "checkbox" : "text", value: "", checked: false
  }]));
  const root = { getElementById: (id) => elements[id] };
  const record = {
    intervalMin: 2, intervalMax: 12, breakMinutes: 5, breakAfter: 10, scanLimit: 25, include: "writer", exclude: "bot",
    bioMode: "has", bioInclude: "music", bioExclude: "crypto",
    followersMin: 100, followersMax: 5000, followingMin: null, followingMax: 300,
    skipVerified: true, skipFollowers: false
  };
  api.applyForm(record, root);
  assert.deepEqual(JSON.parse(JSON.stringify(api.readForm(root))), record);
  assert.equal(api.fields.includes("delay"), false);
});

test("legacy scan limit and empty optional counts load correctly", () => {
  const api = loadSettings();
  const elements = Object.fromEntries(api.fields.map((id) => [id, {
    type: id.startsWith("skip") ? "checkbox" : "text", value: "", checked: false
  }]));
  const root = { getElementById: (id) => elements[id] };
  api.applyForm({ limit: 40, followersMin: null }, root);
  assert.equal(elements.scanLimit.value, 40);
  assert.equal(elements.followersMin.value, "");
});


test("legacy records receive timing defaults and interval ranges are validated", () => {
  const api = loadSettings();
  const elements = Object.fromEntries(api.fields.map((id) => [id, { type: "text", value: "" }]));
  api.applyForm({ scanLimit: 20 }, { getElementById: (id) => elements[id] });
  assert.equal(elements.intervalMin.value, 1);
  assert.equal(elements.intervalMax.value, 30);
  assert.equal(elements.breakMinutes.value, 15);
  assert.equal(elements.breakAfter.value, 30);
  const base = { followersMin: null, followersMax: null, followingMin: null, followingMax: null };
  assert.equal(api.countRangeError(base), "");
  assert.match(api.countRangeError({ ...base, intervalMin: 40 }), /minimum exceeds maximum/);
  assert.match(api.countRangeError({ ...base, breakAfter: 0 }), /break frequency/);
});
