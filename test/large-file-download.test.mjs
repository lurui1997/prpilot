import test from "node:test";
import assert from "node:assert/strict";
import { getFileText } from "../src/github.mjs";

test("large file download errors are not returned as empty file contents", async () => {
  const original = globalThis.fetch;
  process.env.PRPILOT_NO_GH = "1";
  try {
    for (const status of [200, 403, 404, 500]) {
      globalThis.fetch = async (url) => {
        if (String(url).startsWith("https://api.github.com/")) {
          return Response.json({ encoding: "none", content: "", download_url: "https://example.test/large" });
        }
        return new Response(status === 200 ? "large content" : "error", { status });
      };
      const result = getFileText("owner", "repo", "large.txt");
      if (status === 200) assert.equal(await result, "large content");
      else if (status === 404) assert.equal(await result, null);
      else await assert.rejects(result, (err) => err.name === "GitHubError" && err.status === status);
    }
  } finally {
    globalThis.fetch = original;
  }
});
