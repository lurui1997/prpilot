import test from "node:test";
import assert from "node:assert/strict";
import { runRadar } from "../src/commands/radar.mjs";

test("radar reports the failure when every search fails", async () => {
  const network = new Error("network unavailable");
  const limited = Object.assign(new Error("rate limited"), { rateLimited: true });
  await assert.rejects(
    runRadar({ api: async () => { throw network; } }, { langs: ["go"] }),
    (err) => err === network,
  );
  await assert.rejects(
    runRadar({
      api: async (_, { query }) => {
        throw query.q.includes("language:rust") ? limited : network;
      },
    }, { langs: ["go", "rust"] }),
    (err) => err === limited,
  );
});

test("radar keeps partial and genuinely empty search results", async () => {
  const partial = await runRadar({
    api: async (endpoint, { query }) => {
      if (endpoint === "search/repositories") {
        if (query.q.includes("language:rust")) throw new Error("search failed");
        return { items: [{ full_name: "acme/tool", language: "Go" }] };
      }
      if (endpoint === "repos/acme/tool") {
        return { full_name: "acme/tool", stargazers_count: 100, default_branch: "main" };
      }
      return null;
    },
    search: async () => ({ total: 0, items: [] }),
    paginate: async () => [],
    getFileText: async () => null,
    listDir: async () => [],
  }, { langs: ["go", "rust"] });
  assert.equal(partial.scanned, 1);
  const empty = await runRadar({ api: async () => ({ items: [] }) }, { langs: ["go"] });
  assert.equal(empty.scanned, 0);
  assert.deepEqual(empty.results, []);
});
