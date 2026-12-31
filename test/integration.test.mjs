// Integration tests with a mocked GitHub client (offline).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runCheck } from "../src/commands/check.mjs";
import { runScout } from "../src/commands/scout.mjs";
import { runQueue } from "../src/commands/queue.mjs";
import { generateDashboard, serveDirectory } from "../src/commands/dashboard.mjs";

const NOW = Date.parse("2026-12-31T04:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();

function b64(s) {
  return Buffer.from(s).toString("base64");
}

function mockClient() {
  const calls = [];
  const pr = (number, login, assoc, extra = {}) => ({
    number,
    title: "PR " + number,
    user: { login, type: "User" },
    author_association: assoc,
    created_at: daysAgo(4),
    merged_at: daysAgo(3),
    pull_request: { merged_at: daysAgo(3) },
    repository_url: "https://api.github.com/repos/acme/widget",
    html_url: "https://github.com/acme/widget/pull/" + number,
    ...extra,
  });
  const client = {
    calls,
    hasGraphqlAuth: async () => false,
    async api(p, opts = {}) {
      calls.push(p);
      if (p === "repos/acme/widget") return { full_name: "acme/widget", owner: { login: "acme" }, pushed_at: daysAgo(1), stargazers_count: 42, default_branch: "main" };
      if (p === "repos/acme/widget/actions/workflows") return { workflows: [{ name: "ci", state: "active" }] };
      if (p === "repos/acme/widget/actions/runs") return { workflow_runs: [{ conclusion: "success" }] };
      if (p === "repos/acme/widget/issues") {
        return [
          { number: 11, title: "Bug: crash on empty input in parser", body: "Steps to reproduce: run x. Expected ok, actual crash. Version 1.2", labels: [{ name: "bug" }], assignees: [], comments: 0, created_at: daysAgo(2), updated_at: daysAgo(1), state: "open", html_url: "https://github.com/acme/widget/issues/11" },
          { number: 12, title: "Bug: already taken by a PR", body: "broken", labels: [{ name: "bug" }], assignees: [], comments: 0, created_at: daysAgo(2), updated_at: daysAgo(1), state: "open" },
          { number: 13, title: "Bug: assigned", body: "broken", labels: [{ name: "bug" }], assignees: [{ login: "bob" }], comments: 0, created_at: daysAgo(2), updated_at: daysAgo(1), state: "open" },
          { number: 14, title: "Good first issue: improve error message", body: "The error message is confusing", labels: [{ name: "good first issue" }], assignees: [], comments: 0, created_at: daysAgo(5), updated_at: daysAgo(5), state: "open" },
        ];
      }
      if (p === "repos/acme/widget/pulls") {
        if (opts.query && opts.query.state === "open") return [{ number: 20, title: "Fix taken bug", body: "Fixes #12", user: { login: "eve" }, author_association: "CONTRIBUTOR", created_at: daysAgo(1) }];
        return [];
      }
      if (/issues\/\d+\/timeline$/.test(p)) return [];
      if (/issues\/\d+\/comments$/.test(p)) return [];
      if (p === "users/alice") return { login: "alice", name: "Alice", avatar_url: null, html_url: "https://github.com/alice" };
      const m = p.match(/^repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/);
      if (m) return { number: Number(m[3]), draft: false, mergeable_state: m[3] === "31" ? "dirty" : "clean", head: { sha: "sha" + m[3] }, base: { ref: "main" } };
      if (/check-runs$/.test(p)) {
        if (p.includes("sha30")) return { check_runs: [{ status: "completed", conclusion: "failure" }] };
        return { check_runs: [{ status: "completed", conclusion: "success" }] };
      }
      if (/\/status$/.test(p)) return { statuses: [] };
      if (/\/reviews$/.test(p)) {
        if (p.includes("/32/")) return [{ user: { login: "maint" }, state: "CHANGES_REQUESTED", submitted_at: daysAgo(1) }];
        return [];
      }
      const err = new Error("404 " + p);
      err.status = 404;
      throw err;
    },
    async paginate(p, opts = {}) {
      const data = await client.api(p, opts);
      return Array.isArray(data) ? data : [];
    },
    async search(kind, q) {
      calls.push("search:" + q);
      if (q.includes("is:merged") && q.includes("merged:>=")) {
        if (q.includes("author:alice")) {
          return {
            total: 3,
            items: [
              { ...pr(1, "alice", "CONTRIBUTOR"), repository_url: "https://api.github.com/repos/acme/widget", pull_request: { merged_at: daysAgo(0) } },
              { ...pr(2, "alice", "NONE"), repository_url: "https://api.github.com/repos/other/lib", pull_request: { merged_at: daysAgo(2) } },
              { ...pr(3, "alice", "OWNER"), repository_url: "https://api.github.com/repos/alice/own", pull_request: { merged_at: daysAgo(2) } },
            ],
          };
        }
        return { total: 5, items: [pr(1, "c1", "CONTRIBUTOR"), pr(2, "c2", "FIRST_TIME_CONTRIBUTOR"), pr(3, "c3", "NONE"), pr(4, "m", "MEMBER"), pr(5, "acme", "OWNER")] };
      }
      if (q.includes("is:pr is:open author:alice")) {
        return {
          total: 4,
          items: [
            { ...pr(30, "alice", "NONE"), repository_url: "https://api.github.com/repos/ext/ci", state: "open" },
            { ...pr(31, "alice", "NONE"), repository_url: "https://api.github.com/repos/ext/conflict", state: "open" },
            { ...pr(32, "alice", "NONE"), repository_url: "https://api.github.com/repos/ext/review", state: "open" },
            { ...pr(33, "alice", "OWNER"), repository_url: "https://api.github.com/repos/alice/own", state: "open" },
          ],
        };
      }
      if (q.includes("is:pr is:open")) return { total: 2, items: [{ number: 20, title: "Fix taken bug", body: "Fixes #12", user: { login: "eve" }, author_association: "CONTRIBUTOR", created_at: daysAgo(1) }] };
      if (q.includes("is:unmerged")) return { total: 0, items: [] };
      return { total: 0, items: [] };
    },
    async getFileText(owner, repo, file) {
      if (file === "CONTRIBUTING.md") return "Please open an issue first and discuss before submitting a pull request.";
      return null;
    },
    async listDir() {
      return null;
    },
  };
  return client;
}

test("runCheck (mock): discussion-first doc yields CAUTIOUS and gate details", async () => {
  const r = await runCheck(mockClient(), "acme/widget", { now: NOW });
  assert.equal(r.repository, "acme/widget");
  assert.equal(r.checks.velocity.externalMerged, 3);
  assert.equal(r.checks.gates.hardGate, true);
  assert.equal(r.checks.competition.openPrs, 2);
  assert.equal(r.verdict, "CAUTIOUS");
  assert.ok(r.score >= 0 && r.score <= 100);
});

test("runScout (mock): returns only unassigned, uncontested issues", async () => {
  const r = await runScout(mockClient(), "acme/widget", { limit: 10, now: NOW });
  const nums = r.candidates.map((c) => c.number).sort();
  assert.deepEqual(nums, [11, 14]);
  assert.equal(r.scannedIssues, 4);
});

test("runQueue (mock, REST fallback): categorizes P0 buckets", async () => {
  const r = await runQueue(mockClient(), "alice", { now: NOW });
  assert.equal(r.total, 3);
  assert.equal(r.skippedNonExternal, 1);
  assert.deepEqual(r.groups.FAILING_CI.map((p) => p.number), [30]);
  assert.deepEqual(r.groups.CONFLICTS.map((p) => p.number), [31]);
  assert.deepEqual(r.groups.CHANGES_REQUESTED.map((p) => p.number), [32]);
});

test("generateDashboard (mock): writes standalone index.html + data.json and serves them", async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "prpilot-dash-"));
  try {
    const r = await generateDashboard(mockClient(), "alice", { out, tz: "UTC", now: NOW });
    assert.ok(fs.existsSync(path.join(out, "index.html")));
    const data = JSON.parse(fs.readFileSync(path.join(out, "data.json"), "utf8"));
    assert.equal(data.user, "alice");
    assert.equal(data.kpis.mergedWindow, 3);
    assert.equal(data.kpis.mergedWindowExternal, 2);
    assert.equal(data.kpis.openExternal, 3);
    const html = fs.readFileSync(path.join(out, "index.html"), "utf8");
    assert.ok(html.includes('"user":"alice"'));
    assert.ok(html.includes("</script>"));
    assert.equal(r.files.length, 2);

    const server = await serveDirectory(out, 0);
    const port = server.address().port;
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/");
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type"), /text\/html/);
      const dj = await fetch("http://127.0.0.1:" + port + "/data.json");
      assert.equal((await dj.json()).user, "alice");
      const missing = await fetch("http://127.0.0.1:" + port + "/nope.txt");
      assert.equal(missing.status, 404);
      const escape = await fetch("http://127.0.0.1:" + port + "/..%2f..%2fetc%2fpasswd");
      assert.ok(escape.status === 403 || escape.status === 404);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("CLI: --help and argument errors exit cleanly", () => {
  const bin = new URL("../bin/prpilot.mjs", import.meta.url).pathname;
  const help = execFileSync(process.execPath, [bin, "--help"], { encoding: "utf8" });
  assert.match(help, /prpilot check/);
  assert.match(help, /dashboard/);
  assert.throws(() => execFileSync(process.execPath, [bin, "check"], { encoding: "utf8", stdio: "pipe" }), (err) => /requires <owner\/repo>/.test(err.stderr));
  assert.throws(() => execFileSync(process.execPath, [bin, "bogus"], { encoding: "utf8", stdio: "pipe" }), (err) => /Unknown command/.test(err.stderr));
});
