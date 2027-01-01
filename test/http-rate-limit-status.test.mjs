import test from "node:test";
import assert from "node:assert/strict";
import { api } from "../src/github.mjs";

test("HTTP 429 and Retry-After responses are classified as rate limits", async () => {
  const original = globalThis.fetch;
  const previous = process.env.PRPILOT_NO_GH;
  process.env.PRPILOT_NO_GH = "1";
  try {
    const cases = [
      [429, { message: "Too Many Requests" }, {}, true],
      [403, { message: "Please wait" }, { "retry-after": "60" }, true],
      [403, { message: "Forbidden" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000" }, true],
      [403, { message: "Resource not accessible" }, {}, false],
      [500, { message: "Server error" }, {}, false],
    ];
    for (const [status, body, headers, limited] of cases) {
      globalThis.fetch = async () => Response.json(body, { status, headers });
      await assert.rejects(api("user"), (err) => {
        assert.equal(err.name, "GitHubError");
        assert.equal(err.status, status);
        assert.equal(err.rateLimited, limited);
        if (headers["x-ratelimit-reset"]) {
          assert.equal(err.resetAt, new Date(1800000000 * 1000).toISOString());
        }
        return true;
      });
    }
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.PRPILOT_NO_GH;
    else process.env.PRPILOT_NO_GH = previous;
  }
});
