import test from "node:test";
import assert from "node:assert/strict";
import { fetchOpenPrs } from "../src/commands/queue.mjs";

async function ciFor({ failChecks = false, failStatus = false, conclusion = "success" } = {}) {
  const client = {
    search: async () => ({
      total: 1,
      items: [{ number: 1, repository_url: "https://api.github.com/repos/acme/project" }],
    }),
    api: async (path) => {
      if (path.endsWith("/pulls/1")) return { head: { sha: "abc" } };
      if (path.endsWith("/check-runs")) {
        if (failChecks) throw new Error("unavailable");
        return { check_runs: [{ status: "completed", conclusion }] };
      }
      if (path.endsWith("/status")) {
        if (failStatus) throw new Error("unavailable");
        return { statuses: [] };
      }
      if (path.endsWith("/reviews")) return [];
      throw new Error("unexpected path " + path);
    },
  };
  return (await fetchOpenPrs(client, "someone")).prs[0].ci;
}

test("REST queue reports incomplete CI responses as unknown", async () => {
  assert.equal(await ciFor({ failChecks: true, failStatus: true }), "unknown");
  assert.equal(await ciFor({ failChecks: true }), "unknown");
  assert.equal(await ciFor({ failStatus: true }), "unknown");
});

test("REST queue preserves known failures and complete results", async () => {
  assert.equal(await ciFor(), "passing");
  assert.equal(await ciFor({ failStatus: true, conclusion: "failure" }), "failing");
});
