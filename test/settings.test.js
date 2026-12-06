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
    scanLimit: 25, include: "writer", exclude: "bot",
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
