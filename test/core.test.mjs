import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../src/args.mjs";
import { parseRepo, parseUser, parseExclude, isBot, dateInTz, addDays } from "../src/util.mjs";
import { detectGates, scoreRepo } from "../src/commands/check.mjs";
import { rankIssues, referencedIssues } from "../src/commands/scout.mjs";
import { summarizeCi, changesRequested, categorizePr, buildQueue, isExternalRepo } from "../src/commands/queue.mjs";
import { buildDashboardData, renderHtml } from "../src/commands/dashboard.mjs";
import fs from "node:fs";

const NOW = Date.parse("2026-12-31T04:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();

// ---------- args ----------
test("parseArgs: commands, flags and values", () => {
  const a = parseArgs(["check", "owner/repo", "--json"]);
  assert.equal(a.command, "check");
  assert.deepEqual(a.positionals, ["owner/repo"]);
  assert.equal(a.flags.json, true);
  assert.deepEqual(a.errors, []);

  const b = parseArgs(["scout", "o/r", "--limit", "5"]);
  assert.equal(b.flags.limit, 5);
  const c = parseArgs(["dashboard", "someuser", "--out=./site", "--serve", "--port", "5000", "--exclude", "a,b"]);
  assert.equal(c.flags.out, "./site");
  assert.equal(c.flags.serve, true);
  assert.equal(c.flags.port, 5000);
  assert.equal(c.flags.exclude, "a,b");
});

test("parseArgs: errors for unknown command/option and bad values", () => {
  assert.match(parseArgs(["frobnicate"]).errors[0], /Unknown command/);
  assert.match(parseArgs(["check", "o/r", "--wat"]).errors[0], /Unknown option/);
  assert.match(parseArgs(["scout", "o/r", "--limit", "0"]).errors[0], /--limit/);
  assert.match(parseArgs(["dashboard", "u", "--port", "99999"]).errors[0], /--port/);
  assert.match(parseArgs(["dashboard", "u", "--tz", "Mars/Base"]).errors[0], /time zone/);
  assert.match(parseArgs(["scout", "o/r", "--limit"]).errors[0], /requires a value/);
  assert.equal(parseArgs(["--help"]).command, "help");
});

test("util: repo/user parsing and helpers", () => {
  assert.deepEqual(parseRepo("https://github.com/vllm-project/semantic-router.git"), { owner: "vllm-project", repo: "semantic-router", full: "vllm-project/semantic-router" });
  assert.throws(() => parseRepo("nope"), /Invalid repository/);
  assert.equal(parseUser("@octocat"), "octocat");
  assert.throws(() => parseUser("bad user"), /Invalid GitHub/);
  assert.deepEqual(parseExclude(" Owner1, @owner2 ,,"), ["owner1", "owner2"]);
  assert.equal(isBot({ login: "dependabot[bot]", type: "Bot" }), true);
  assert.equal(isBot({ login: "renovate" }), true);
  assert.equal(isBot({ login: "alice", type: "User" }), false);
  assert.equal(dateInTz("2026-12-30T17:30:00Z", "Asia/Shanghai"), "2026-12-31");
  assert.equal(dateInTz("2026-12-30T17:30:00Z", "UTC"), "2026-12-30");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

// ---------- check ----------
test("detectGates: CLA and discussion-first signals", () => {
  assert.equal(detectGates("All contributors must sign the CLA via https://cla-assistant.io/x")[0].id, "cla-assistant");
  assert.ok(detectGates("Please sign the Contributor License Agreement before we can merge.").some((g) => g.id === "cla-required"));
  assert.ok(detectGates("This project uses EasyCLA.").some((g) => g.id === "easycla"));
  assert.ok(detectGates("Sign the Google CLA at cla.developers.google.com").some((g) => g.hard));
  const dolt = "We've decided not to accept PRs for issues the author hasn't discussed with us first, so we're closing this one.";
  assert.ok(detectGates(dolt).some((g) => g.id === "discussion-first" && g.hard));
  assert.ok(detectGates("Please discuss the change in an issue before opening a pull request.").some((g) => g.id === "discussion-first"));
  assert.deepEqual(detectGates("Thanks for the fix! LGTM, merging."), []);
  assert.deepEqual(detectGates(""), []);
});

function fastSnap(overrides = {}) {
  const mergedRecent = [];
  for (let i = 0; i < 6; i++) {
    mergedRecent.push({ user: { login: "ext" + i, type: "User" }, author_association: "CONTRIBUTOR", created_at: daysAgo(5), merged_at: daysAgo(4) });
  }
  mergedRecent.push({ user: { login: "maint", type: "User" }, author_association: "MEMBER", created_at: daysAgo(3), merged_at: daysAgo(3) });
  mergedRecent.push({ user: { login: "dependabot[bot]", type: "Bot" }, author_association: "NONE", created_at: daysAgo(3), merged_at: daysAgo(2) });
  return {
    repo: { full_name: "acme/widget", ownerLogin: "acme", archived: false, pushed_at: daysAgo(1) },
    mergedRecent,
    openPrs: [{ user: { login: "x" }, author_association: "CONTRIBUTOR", created_at: daysAgo(2) }],
    docs: [{ path: "CONTRIBUTING.md", text: "Fork the repo, add tests, open a PR." }],
    closedPrComments: [],
    workflows: [{ name: "ci", state: "active" }],
    runs: [{ conclusion: "success" }, { conclusion: "success" }],
    now: NOW,
    ...overrides,
  };
}

test("scoreRepo: fast-merging repo gets FAST_MERGE with high score", () => {
  const r = scoreRepo(fastSnap());
  assert.equal(r.verdict, "FAST_MERGE");
  assert.ok(r.score >= 70, "score " + r.score);
  assert.equal(r.checks.velocity.externalMerged, 6);
  assert.equal(r.checks.velocity.mergedTotal, 8);
  assert.equal(r.checks.gates.hardGate, false);
});

test("scoreRepo: discussion-first gate caps verdict at CAUTIOUS", () => {
  const r = scoreRepo(fastSnap({ closedPrComments: [{ body: "We do not accept PRs for issues the author hasn't discussed with us first.", user: { login: "maint" }, author_association: "MEMBER", fromOther: true }] }));
  assert.equal(r.checks.gates.hardGate, true);
  assert.equal(r.verdict, "CAUTIOUS");
  assert.ok(r.warnings.some((w) => /Hard gate/.test(w)));
});

test("scoreRepo: CLA in contributing docs is detected", () => {
  const r = scoreRepo(fastSnap({ docs: [{ path: "CONTRIBUTING.md", text: "You must sign the CLA before your PR can be merged. cla-assistant will comment." }] }));
  assert.equal(r.checks.gates.score, 0);
  assert.notEqual(r.verdict, "FAST_MERGE");
});

test("scoreRepo: dead repo with no external merges is AVOID", () => {
  const r = scoreRepo(fastSnap({
    mergedRecent: [{ user: { login: "acme" }, author_association: "OWNER", created_at: daysAgo(40), merged_at: daysAgo(40) }],
    openPrs: Array.from({ length: 80 }, (_, i) => ({ user: { login: "u" + i }, author_association: "NONE", created_at: daysAgo(90) })),
    runs: [{ conclusion: "action_required" }, { conclusion: "action_required" }, { conclusion: "action_required" }, { conclusion: "failure" }],
    repo: { full_name: "acme/widget", ownerLogin: "acme", pushed_at: daysAgo(400) },
  }));
  assert.equal(r.verdict, "AVOID");
  assert.ok(r.score < 45);
  assert.ok(r.checks.friction.actionRequired === 3);
});

test("scoreRepo: archived repo is AVOID with score 0", () => {
  const r = scoreRepo(fastSnap({ repo: { full_name: "acme/old", ownerLogin: "acme", archived: true, pushed_at: daysAgo(2) } }));
  assert.equal(r.verdict, "AVOID");
  assert.equal(r.score, 0);
});

// ---------- scout ----------
test("referencedIssues: finds closing keywords and mentions", () => {
  const refs = referencedIssues([
    { number: 50, title: "Fix crash", body: "Fixes #12 and closes #13" },
    { number: 51, title: "Related to #14", body: "" },
    { number: 52, title: "self #52", body: "see other/repo#99" },
  ]);
  assert.deepEqual(refs.get(12), [50]);
  assert.deepEqual(refs.get(13), [50]);
  assert.deepEqual(refs.get(14), [51]);
  assert.equal(refs.has(52), false);
  assert.equal(refs.has(99), false);
});

test("rankIssues: keeps unassigned zero-competition bugs, rejects the rest", () => {
  const fence = String.fromCharCode(96, 96, 96);
  const issues = [
    { number: 1, title: "Crash when parsing empty config file", body: ("Steps to reproduce: " + fence + " run " + fence + " Expected ok, actual crash. ").repeat(3), labels: [{ name: "bug" }], assignees: [], comments: 0, created_at: daysAgo(2), updated_at: daysAgo(1), state: "open", html_url: "u1" },
    { number: 2, title: "Typo in docs for the CLI helper", body: "small", labels: [{ name: "good first issue" }], assignees: [], comments: 1, created_at: daysAgo(10), updated_at: daysAgo(9), state: "open" },
    { number: 3, title: "Bug: assigned already to someone", body: "x", labels: [{ name: "bug" }], assignees: [{ login: "bob" }], comments: 0, created_at: daysAgo(1), updated_at: daysAgo(1), state: "open" },
    { number: 4, title: "Bug: already has a competing PR", body: "x", labels: [{ name: "bug" }], assignees: [], comments: 0, created_at: daysAgo(1), updated_at: daysAgo(1), state: "open" },
    { number: 5, title: "Bug: linked via timeline", body: "x", labels: [{ name: "bug" }], assignees: [], comments: 0, created_at: daysAgo(1), updated_at: daysAgo(1), state: "open" },
    { number: 6, title: "Bug: claimed in comments", body: "x", labels: [{ name: "bug" }], assignees: [], comments: 2, created_at: daysAgo(1), updated_at: daysAgo(1), state: "open" },
    { number: 7, title: "Add dark mode feature", body: "x", labels: [{ name: "enhancement" }], assignees: [], comments: 0, created_at: daysAgo(1), updated_at: daysAgo(1), state: "open" },
    { number: 8, title: "Bug: wontfix", body: "x", labels: [{ name: "bug" }, { name: "wontfix" }], assignees: [], comments: 0, created_at: daysAgo(1), updated_at: daysAgo(1), state: "open" },
    { number: 9, title: "A pull request item", pull_request: {}, labels: [{ name: "bug" }], created_at: daysAgo(1) },
  ];
  const openPrs = [{ number: 100, title: "Fix #4", body: "Fixes #4" }];
  const res = rankIssues({
    issues,
    openPrs,
    linked: { 5: [{ number: 101, state: "open" }] },
    commentsByIssue: { 6: [{ body: "I'd like to work on this!", user: { login: "carol" } }] },
    now: NOW,
    limit: 10,
  });
  const nums = res.candidates.map((c) => c.number);
  assert.deepEqual(nums.sort(), [1, 2]);
  assert.equal(res.candidates[0].number, 1, "clear recent bug ranks first");
  const rej = Object.fromEntries(res.rejected.map((r) => [r.number, r.reasons.join("; ")]));
  assert.match(rej[3], /assigned/);
  assert.match(rej[4], /linked open PR/);
  assert.match(rej[5], /linked open PR/);
  assert.match(rej[6], /claimed/);
  assert.match(rej[7], /not a bug/);
  assert.match(rej[8], /wontfix/);
  assert.equal(rej[9], undefined);
});

test("rankIssues: merged linked PR does not count as competition; limit applies", () => {
  const issues = Array.from({ length: 5 }, (_, i) => ({ number: i + 1, title: "Bug number " + (i + 1) + " in parser", body: "Steps to reproduce: ... expected actual", labels: [{ name: "bug" }], assignees: [], comments: 0, created_at: daysAgo(3), updated_at: daysAgo(3), state: "open" }));
  const res = rankIssues({ issues, openPrs: [], linked: { 1: [{ number: 77, state: "closed" }] }, now: NOW, limit: 3 });
  assert.equal(res.totalCandidates, 5);
  assert.equal(res.candidates.length, 3);
});

// ---------- queue ----------
test("summarizeCi and changesRequested", () => {
  assert.equal(summarizeCi({ checkRuns: [{ status: "completed", conclusion: "success" }] }), "passing");
  assert.equal(summarizeCi({ checkRuns: [{ status: "completed", conclusion: "failure" }] }), "failing");
  assert.equal(summarizeCi({ checkRuns: [{ status: "completed", conclusion: "skipped" }, { status: "queued", conclusion: null }] }), "pending");
  assert.equal(summarizeCi({ checkRuns: [{ status: "completed", conclusion: "cancelled" }] }), "passing");
  assert.equal(summarizeCi({ statuses: [{ state: "error" }] }), "failing");
  assert.equal(summarizeCi({}), "none");
  assert.equal(summarizeCi({ rollupState: "FAILURE" }), "failing");
  assert.equal(summarizeCi({ rollupState: "SUCCESS" }), "passing");

  assert.equal(changesRequested([{ user: { login: "m" }, state: "CHANGES_REQUESTED", submitted_at: "2026-01-01" }]), true);
  assert.equal(changesRequested([
    { user: { login: "m" }, state: "CHANGES_REQUESTED", submitted_at: "2026-01-01" },
    { user: { login: "m" }, state: "APPROVED", submitted_at: "2026-01-02" },
  ]), false);
  assert.equal(changesRequested([], "CHANGES_REQUESTED"), true);
  assert.equal(changesRequested([], "APPROVED"), false);
});

test("categorizePr priority: CI > changes > conflicts > ready", () => {
  assert.equal(categorizePr({ ci: "failing", changesRequested: true, mergeableState: "dirty" }).group, "FAILING_CI");
  assert.equal(categorizePr({ ci: "passing", changesRequested: true, mergeableState: "dirty" }).group, "CHANGES_REQUESTED");
  assert.equal(categorizePr({ ci: "passing", changesRequested: false, mergeableState: "dirty" }).group, "CONFLICTS");
  assert.equal(categorizePr({ ci: "passing", changesRequested: false, mergeableState: "conflicting" }).group, "CONFLICTS");
  assert.equal(categorizePr({ ci: "pending", changesRequested: false, mergeableState: "blocked" }).group, "READY_WAITING");
  assert.deepEqual(categorizePr({ ci: "failing", changesRequested: true, mergeableState: "dirty" }).flags, ["FAILING_CI", "CHANGES_REQUESTED", "CONFLICTS"]);
});

test("buildQueue groups external PRs and skips own/excluded owners", () => {
  const prs = [
    { repo: "ext/a", number: 1, title: "a", ci: "failing", changesRequested: false, mergeableState: "blocked", updatedAt: daysAgo(1) },
    { repo: "ext/b", number: 2, title: "b", ci: "passing", changesRequested: true, mergeableState: "clean", updatedAt: daysAgo(2) },
    { repo: "ext/c", number: 3, title: "c", ci: "passing", changesRequested: false, mergeableState: "dirty", updatedAt: daysAgo(3) },
    { repo: "ext/d", number: 4, title: "d", ci: "passing", changesRequested: false, mergeableState: "clean", updatedAt: daysAgo(1) },
    { repo: "me/own", number: 5, title: "own", ci: "failing", changesRequested: false, mergeableState: "dirty", updatedAt: daysAgo(1) },
    { repo: "OrgMine/x", number: 6, title: "org", ci: "failing", changesRequested: false, mergeableState: "dirty", updatedAt: daysAgo(1) },
  ];
  const q = buildQueue(prs, { user: "me", exclude: ["orgmine"], now: NOW });
  assert.equal(q.total, 4);
  assert.equal(q.skippedNonExternal, 2);
  assert.deepEqual(q.counts, { FAILING_CI: 1, CHANGES_REQUESTED: 1, CONFLICTS: 1, READY_WAITING: 1 });
  assert.equal(q.needsAction, 3);
  const all = buildQueue(prs, { user: "me", includeOwn: true, now: NOW });
  assert.equal(all.total, 6); // includeOwn keeps own repos; --exclude still applies only when listed
  assert.equal(isExternalRepo("Me/x", "me"), false);
});

// ---------- dashboard ----------
test("buildDashboardData aggregates daily series, heatmap and queues", () => {
  const merged = [
    { repo: "ext/a", number: 1, title: "one", url: "u", mergedAt: "2026-12-31T01:00:00Z" },
    { repo: "ext/a", number: 2, title: "two", url: "u", mergedAt: "2026-12-30T01:00:00Z" },
    { repo: "me/own", number: 3, title: "own", url: "u", mergedAt: "2026-12-30T01:00:00Z" },
    { repo: "ext/b", number: 4, title: "old", url: "u", mergedAt: "2026-11-01T01:00:00Z" },
  ];
  const openPrs = [
    { repo: "ext/a", number: 9, title: "open", url: "u", ci: "failing", review: "none", changesRequested: false, mergeableState: "blocked", createdAt: daysAgo(2), updatedAt: daysAgo(1) },
    { repo: "me/own", number: 10, title: "own open", url: "u", ci: "passing", review: "none", changesRequested: false, mergeableState: "clean", createdAt: daysAgo(2), updatedAt: daysAgo(1) },
  ];
  const d = buildDashboardData({ user: "me", merged, openPrs, tz: "UTC", now: NOW });
  assert.equal(d.daily.length, 30);
  assert.equal(d.daily.at(-1).date, "2026-12-31");
  assert.equal(d.kpis.mergedToday, 1);
  assert.equal(d.kpis.mergedWindow, 3);
  assert.equal(d.kpis.mergedWindowExternal, 2);
  assert.equal(d.kpis.openExternal, 1);
  assert.equal(d.kpis.openTotal, 2);
  assert.equal(d.kpis.needsAction, 1);
  assert.equal(d.heatmap.length, 30);
  assert.equal(d.recentMerged[0].number, 1);
  assert.equal(d.openPrs.find((p) => p.number === 9).status, "FAILING_CI");
  assert.equal(d.openPrs.find((p) => p.number === 10).status, "OWN_REPO");
  assert.equal(d.repos[0].repo, "ext/a");
  assert.equal(d.heatmapStats.bestCount, 2);
});

test("renderHtml embeds data safely and template has no personal data", () => {
  const template = fs.readFileSync(new URL("../src/dashboard/template.html", import.meta.url), "utf8");
  for (const bad of ["lurui1997", "aikipedia", "Liz-Kit", "liz-kit", "alma", "opc-pr", "SSE"]) {
    assert.equal(template.toLowerCase().includes(bad.toLowerCase()), false, "template contains " + bad);
  }
  const html = renderHtml(template, { user: "x", evil: "</script><script>alert(1)</script>" });
  assert.equal(html.includes("/*__PRPILOT_DATA__*/"), false);
  assert.equal(html.includes("</script><script>alert(1)"), false);
  assert.ok(html.includes(String.fromCharCode(92) + "u003c/script>"));
});
