import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "../src/args.mjs";
import { createTheme, isColorEnabled, stripAnsi } from "../src/ui.mjs";
import { parseLangs, buildRadarQueries, rankRadarResults, runRadar, formatRadar } from "../src/commands/radar.mjs";
import { parseGhScopes, evaluateDoctor, formatDoctor } from "../src/commands/doctor.mjs";
import { buildPagesWorkflow, runInitPages, formatInitPages } from "../src/commands/init-pages.mjs";
import { renderHtml } from "../src/commands/dashboard.mjs";

test("ui: NO_COLOR disables ANSI escape codes and scoreBar/pill/columns render cleanly", () => {
  assert.equal(isColorEnabled({ NO_COLOR: "1" }, { isTTY: true }), false);
  assert.equal(isColorEnabled({ FORCE_COLOR: "1" }, { isTTY: false }), true);
  assert.equal(isColorEnabled({}, { isTTY: false }), false);

  const plain = createTheme(() => false);
  assert.equal(plain.pill("FAST_MERGE"), "● FAST_MERGE");
  assert.equal(plain.pill("CAUTIOUS"), "▲ CAUTIOUS");
  assert.equal(plain.pill("AVOID"), "✕ AVOID");
  assert.equal(plain.scoreBar(90, 100, 10), "█████████░  90/100");

  const colored = createTheme(() => true);
  const bar = colored.scoreBar(80, 100, 10);
  assert.match(bar, /\x1b\[/);
  assert.equal(stripAnsi(bar), "████████░░  80/100");

  const cols = plain.columns([
    ["a", "longer"],
    ["bb", "x"],
  ]);
  assert.equal(cols.length, 2);
  assert.ok(cols[0].startsWith("  a   longer"));
});

test("parseArgs: supports doctor, radar, init-pages and new flags", () => {
  const r1 = parseArgs(["radar", "--lang", "go,rust", "--topic", "ai", "--limit", "4", "--min-stars", "100", "--max-stars", "10000", "--json"]);
  assert.deepEqual(r1.errors, []);
  assert.equal(r1.command, "radar");
  assert.equal(r1.flags.lang, "go,rust");
  assert.equal(r1.flags.topic, "ai");
  assert.equal(r1.flags.limit, 4);
  assert.equal(r1.flags["min-stars"], 100);
  assert.equal(r1.flags["max-stars"], 10000);
  assert.equal(r1.flags.json, true);

  const r2 = parseArgs(["doctor", "--json"]);
  assert.deepEqual(r2.errors, []);
  assert.equal(r2.command, "doctor");

  const r3 = parseArgs(["init-pages", "octocat", "--out", ".github/workflows/pages.yml", "--tz", "UTC"]);
  assert.deepEqual(r3.errors, []);
  assert.equal(r3.command, "init-pages");
  assert.deepEqual(r3.positionals, ["octocat"]);
});

test("radar: builds queries, ranks FAST_MERGE before CAUTIOUS/AVOID, and formats cleanly", async () => {
  assert.deepEqual(parseLangs("Go, Rust , "), ["go", "rust"]);
  const qs = buildRadarQueries({ langs: ["go", "python"], topic: "ai", minStars: 100, maxStars: 5000, now: Date.parse("2026-12-31T00:00:00Z") });
  assert.equal(qs.length, 2);
  assert.match(qs[0].q, /language:go/);
  assert.match(qs[0].q, /topic:ai/);
  assert.match(qs[0].q, /stars:100..5000/);

  const ranked = rankRadarResults(
    [
      { repository: "a/slow", verdict: "AVOID", score: 40, stars: 500, checks: { velocity: { externalMerged: 0 } } },
      { repository: "b/cautious", verdict: "CAUTIOUS", score: 75, stars: 900, checks: { velocity: { externalMerged: 5 } } },
      { repository: "c/fast", verdict: "FAST_MERGE", score: 88, stars: 300, checks: { velocity: { externalMerged: 8 } } },
    ],
    { limit: 2 },
  );
  assert.deepEqual(ranked.map((x) => x.repository), ["c/fast", "b/cautious"]);

  const mockClient = {
    async api(endpoint) {
      if (endpoint === "search/repositories") {
        return {
          items: [
            { full_name: "acme/fast-tool", language: "Go", stargazers_count: 1200, description: "Fast Go tool", html_url: "https://github.com/acme/fast-tool" },
          ],
        };
      }
      if (endpoint === "repos/acme/fast-tool") {
        return { full_name: "acme/fast-tool", stargazers_count: 1200, archived: false, disabled: false, default_branch: "main", pushed_at: "2026-12-30T00:00:00Z" };
      }
      if (endpoint === "search/issues") {
        return { total_count: 6, items: [{ user: { login: "ext1" }, author_association: "CONTRIBUTOR", created_at: "2026-12-28T00:00:00Z" }] };
      }
      if (endpoint.includes("actions/workflows")) return { workflows: [{ state: "active" }] };
      if (endpoint.includes("actions/runs")) return { workflow_runs: [{ conclusion: "success" }] };
      return [];
    },
    async search() { return { total_count: 6, items: [{ user: { login: "ext1" }, author_association: "CONTRIBUTOR", created_at: "2026-12-28T00:00:00Z", pull_request: { merged_at: "2026-12-29T00:00:00Z" } }] }; },
    async paginate() { return []; },
    async getFileText() { return ""; },
    async listDir() { return []; },
  };
  const res = await runRadar(mockClient, { langs: ["go"], limit: 2, now: Date.parse("2026-12-31T00:00:00Z") });
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].repository, "acme/fast-tool");
  const out = formatRadar(res, createTheme(() => false));
  assert.match(out, /PR Pilot Radar/);
  assert.match(out, /acme\/fast-tool/);
  assert.match(out, /prpilot scout acme\/fast-tool/);
});

test("doctor: parses gh scopes and flags missing workflow scope & git noreply tips", () => {
  assert.deepEqual(parseGhScopes("  - Token scopes: 'gist', 'read:org', 'repo'"), ["gist", "read:org", "repo"]);
  const rep = evaluateDoctor({
    nodeVersion: "v20.11.0",
    auth: { mode: "gh", label: "gh CLI (authenticated)" },
    ghScopes: ["repo", "read:org"],
    gitName: "Octocat",
    gitEmail: "octocat@example.com",
    rateLimit: {
      resources: {
        core: { remaining: 4950, limit: 5000, reset: 1798718400 },
        graphql: { remaining: 4990, limit: 5000, reset: 1798718400 },
        search: { remaining: 30, limit: 30, reset: 1798718400 },
      },
    },
    now: Date.parse("2026-12-31T00:00:00Z"),
  });
  assert.equal(rep.ready, true);
  assert.equal(rep.status, "PASS");
  const authChk = rep.checks.find((c) => c.id === "auth");
  assert.match(authChk.hint, /workflow scope absent/);
  const gitChk = rep.checks.find((c) => c.id === "git");
  assert.match(gitChk.hint, /noreply/);

  const formatted = formatDoctor(rep, createTheme(() => false));
  assert.match(formatted, /PR Pilot Doctor/);
  assert.match(formatted, /REST 4950\/5000/);
});

test("init-pages: builds valid GitHub Pages workflow YAML and writes to disk", async () => {
  const yaml = buildPagesWorkflow({ user: "octocat", exclude: ["my-org"], tz: "Asia/Shanghai", days: 30 });
  assert.ok(yaml.includes('cron: "0 */6 * * *"'));
  assert.match(yaml, /workflow_dispatch:/);
  assert.ok(yaml.includes("npx --yes oss-pr-pilot dashboard octocat --out ./dist-dashboard --tz Asia/Shanghai --days 30 --exclude my-org"));
  assert.ok(yaml.includes("actions/deploy-pages@v4"));

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "prpilot-init-pages-"));
  try {
    const target = path.join(tmp, ".github/workflows/prpilot-dashboard.yml");
    const r = await runInitPages("octocat", { out: target });
    const written = await fs.readFile(r.outPath, "utf8");
    assert.equal(written.includes("octocat"), true);
    const msg = formatInitPages(r, createTheme(() => false));
    assert.match(msg, /GitHub Pages Workflow Ready/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("dashboard template: includes interactive tooltips, status filter chips, clean footer, and no personal data", async () => {
  const rawTmpl = await fs.readFile(new URL("../src/dashboard/template.html", import.meta.url), "utf8");
  const html = renderHtml(rawTmpl, {
    user: "octocat",
    timezone: "UTC",
    windowDays: 30,
    generatedLocal: "2026-12-31 12:00",
    kpis: {},
    daily: [],
    heatmap: [],
    heatmapStats: {},
    repos: [],
    recentMerged: [],
    openPrs: [],
  });
  assert.match(html, /id="statusChips"/);
  assert.match(html, /Needs Changes/);
  assert.match(html, /showTip/);
  assert.match(html, /Generated by prpilot/);
  assert.doesNotMatch(html, /lurui1997|aikipedia|Liz-Kit/i);
});
