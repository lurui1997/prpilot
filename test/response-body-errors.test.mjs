import test from "node:test";
import assert from "node:assert/strict";
import { api } from "../src/github.mjs";

test("failures while reading a GitHub response body become GitHubError", async () => {
  process.env.PRPILOT_NO_GH = "1";
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: true,
      text: async () => { throw new TypeError("terminated"); },
    });
    await assert.rejects(api("user"), (err) => {
      assert.equal(err.name, "GitHubError");
      assert.equal(err.path, "user");
      assert.match(err.message, /Network error.*terminated/);
      return true;
    });
    globalThis.fetch = async () => Response.json({ login: "octocat" });
    assert.deepEqual(await api("user"), { login: "octocat" });
  } finally {
    globalThis.fetch = original;
  }
});
