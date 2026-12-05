const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadBackground() {
  const saved = {};
  let listener;
  const chrome = {
    storage: { local: {
      async get(key) { return { [key]: saved[key] }; },
      async set(values) { Object.assign(saved, values); },
      async remove(key) { delete saved[key]; }
    } },
    runtime: { onMessage: { addListener(callback) { listener = callback; } } }
  };
  const source = fs.readFileSync(path.join(__dirname, "../background.js"), "utf8");
  vm.runInNewContext(source, { chrome, crypto: require("node:crypto").webcrypto, URL, Date });
  return { saved, send: (message) => new Promise((resolve) => listener(message, {}, resolve)) };
}

test("confirmed unfollows are saved once and survive duplicate delivery", async () => {
  const { saved, send } = loadBackground();
  const message = { type: "RECORD_UNFOLLOW", id: "74b23470-19b6-4b86-94b6-86a707d64159:alice",
    owner: "owner", handle: "alice", name: "Alice", avatarUrl: "https://pbs.twimg.com/profile_images/a.jpg" };
  assert.equal((await send(message)).ok, true);
  assert.equal((await send(message)).ok, true);
  assert.equal(saved["unfollowHistory:v1"].length, 1);
  assert.equal(saved["unfollowHistory:v1"][0].handle, "alice");
  assert.equal(saved["unfollowHistory:v1"][0].owner, "owner");
});

test("invalid history records are rejected and clearing removes saved entries", async () => {
  const { saved, send } = loadBackground();
  const invalid = await send({ type: "RECORD_UNFOLLOW", id: "invalid", owner: "owner", handle: "alice" });
  assert.match(invalid.error, /Invalid unfollow history record/);
  assert.equal(saved["unfollowHistory:v1"], undefined);
  saved["unfollowHistory:v1"] = [{ id: "older" }];
  assert.equal((await send({ type: "CLEAR_UNFOLLOW_HISTORY" })).ok, true);
  assert.equal(saved["unfollowHistory:v1"], undefined);
});

test("a still-running older content script can save its confirmed unfollow", async () => {
  const { saved, send } = loadBackground();
  assert.equal((await send({ type: "RECORD_UNFOLLOW", owner: "owner", handle: "alice", name: "Alice" })).ok, true);
  assert.equal(saved["unfollowHistory:v1"].length, 1);
  assert.match(saved["unfollowHistory:v1"][0].id, /^[a-f0-9-]{36}$/);
});
