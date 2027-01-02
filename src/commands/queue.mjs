// prpilot queue <github-user>: P0 unblocking audit of a user's open external PRs.

import { parseUser, parseExclude, repoFromUrl, ageDays, round, truncate, color } from "../util.mjs";
import { ui } from "../ui.mjs";

export const QUEUE_GROUPS = ["FAILING_CI", "CHANGES_REQUESTED", "CONFLICTS", "READY_WAITING"];

const FAIL_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure", "action_required"]);

/** Summarize CI from check-runs + legacy statuses. */
export function summarizeCi({ checkRuns = [], statuses = [], rollupState = null } = {}) {
  if (rollupState) {
    const s = String(rollupState).toUpperCase();
    if (s === "FAILURE" || s === "ERROR") return "failing";
    if (s === "PENDING" || s === "EXPECTED") return "pending";
    if (s === "SUCCESS") return "passing";
  }
  let failing = 0;
  let pending = 0;
  let total = 0;
  for (const c of checkRuns) {
    total++;
    if (c.status && c.status !== "completed") pending++;
    else if (FAIL_CONCLUSIONS.has(c.conclusion)) failing++;
  }
  for (const s of statuses) {
    total++;
    if (s.state === "failure" || s.state === "error") failing++;
    else if (s.state === "pending") pending++;
  }
  if (failing) return "failing";
  if (pending) return "pending";
  if (!total) return "none";
  return "passing";
}

/** Latest review state per reviewer; true if any reviewer's latest decisive review is CHANGES_REQUESTED. */
export function changesRequested(reviews = [], reviewDecision = null) {
  if (reviewDecision) return String(reviewDecision).toUpperCase() === "CHANGES_REQUESTED";
  const latest = new Map();
  const sorted = [...reviews].sort((a, b) => new Date(a.submitted_at || 0) - new Date(b.submitted_at || 0));
  for (const r of sorted) {
    const state = String(r.state || "").toUpperCase();
    if (state === "COMMENTED" || state === "PENDING") continue;
    const who = (r.user && r.user.login) || "?";
    latest.set(who, state);
  }
  return [...latest.values()].includes("CHANGES_REQUESTED");
}

export function reviewSummary(reviews = [], reviewDecision = null) {
  if (reviewDecision) {
    const d = String(reviewDecision).toUpperCase();
    return d === "CHANGES_REQUESTED" ? "changes_requested" : d === "APPROVED" ? "approved" : "review_required";
  }
  if (changesRequested(reviews)) return "changes_requested";
  const latest = new Map();
  const sorted = [...reviews].sort((a, b) => new Date(a.submitted_at || 0) - new Date(b.submitted_at || 0));
  for (const r of sorted) {
    const state = String(r.state || "").toUpperCase();
    if (state === "COMMENTED" || state === "PENDING") continue;
    const who = (r.user && r.user.login) || "?";
    latest.set(who, state);
  }
  if ([...latest.values()].includes("APPROVED")) return "approved";
  return reviews.length ? "commented" : "none";
}

/**
 * Categorize one normalized PR:
 * { mergeableState, ci, changesRequested }
 * Priority: failing CI > changes requested > conflicts > ready/waiting.
 */
export function categorizePr(pr) {
  const flags = [];
  if (pr.ci === "failing") flags.push("FAILING_CI");
  if (pr.changesRequested) flags.push("CHANGES_REQUESTED");
  const ms = String(pr.mergeableState || "").toLowerCase();
  if (ms === "dirty" || ms === "conflicting") flags.push("CONFLICTS");
  const group = flags[0] || "READY_WAITING";
  return { group, flags };
}

export function isExternalRepo(repoFull, user, exclude = [], includeOwn = false) {
  const owner = String(repoFull || "").split("/")[0].toLowerCase();
  if (!owner) return false;
  if (exclude.includes(owner)) return false;
  if (!includeOwn && owner === String(user).toLowerCase()) return false;
  return true;
}

export function buildQueue(prs, { user, exclude = [], includeOwn = false, now = Date.now() } = {}) {
  const groups = Object.fromEntries(QUEUE_GROUPS.map((g) => [g, []]));
  let skipped = 0;
  for (const pr of prs) {
    if (!isExternalRepo(pr.repo, user, exclude, includeOwn)) {
      skipped++;
      continue;
    }
    const { group, flags } = categorizePr(pr);
    groups[group].push({
      repo: pr.repo,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      draft: !!pr.draft,
      ci: pr.ci,
      review: pr.review,
      mergeableState: pr.mergeableState || "unknown",
      flags,
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
      ageDays: round(ageDays(pr.createdAt, now), 1),
    });
  }
  for (const g of QUEUE_GROUPS) groups[g].sort((a, b) => new Date(a.updatedAt || 0) - new Date(b.updatedAt || 0));
  const counts = Object.fromEntries(QUEUE_GROUPS.map((g) => [g, groups[g].length]));
  const total = QUEUE_GROUPS.reduce((n, g) => n + groups[g].length, 0);
  const needsAction = counts.FAILING_CI + counts.CHANGES_REQUESTED + counts.CONFLICTS;
  return { user, total, skippedNonExternal: skipped, counts, needsAction, groups };
}

async function safe(p, fallback) {
  try {
    return await p;
  } catch (err) {
    if (err && err.rateLimited) throw err;
    return fallback;
  }
}

const GQL_OPEN_PRS = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 20, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number title url isDraft createdAt updatedAt
        mergeable mergeStateStatus reviewDecision
        repository { nameWithOwner }
        baseRefName
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;

/** Fetch open PRs with status in a few GraphQL calls (authenticated). */
export async function fetchOpenPrsGraphql(client, user, { maxPages = 15 } = {}) {
  const prs = [];
  let after = null;
  let total = 0;
  for (let page = 0; page < maxPages; page++) {
    const data = await client.graphql(GQL_OPEN_PRS, { q: "is:pr is:open author:" + user, after });
    const sr = data && data.search;
    if (!sr) break;
    total = sr.issueCount || 0;
    for (const n of sr.nodes || []) {
      if (!n || !n.number) continue;
      const rollup = n.commits && n.commits.nodes && n.commits.nodes[0] && n.commits.nodes[0].commit.statusCheckRollup;
      const decision = n.reviewDecision || null;
      prs.push({
        repo: n.repository.nameWithOwner,
        number: n.number,
        title: n.title,
        url: n.url,
        draft: !!n.isDraft,
        state: "open",
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        mergeableState: String(n.mergeStateStatus || n.mergeable || "unknown").toLowerCase(),
        ci: rollup ? summarizeCi({ rollupState: rollup.state }) : "none",
        changesRequested: decision === "CHANGES_REQUESTED",
        review: decision ? reviewSummary([], decision) : "none",
        base: n.baseRefName,
      });
    }
    if (!sr.pageInfo || !sr.pageInfo.hasNextPage) break;
    after = sr.pageInfo.endCursor;
  }
  return { total, prs };
}

/** Fetch and normalize a user's open PRs (external filtering happens in buildQueue). */
export async function fetchOpenPrs(client, user, { maxPages = 3 } = {}) {
  if (client.graphql && (!client.hasGraphqlAuth || (await client.hasGraphqlAuth()))) {
    try {
      return await fetchOpenPrsGraphql(client, user);
    } catch (err) {
      if (err && err.rateLimited) throw err;
      // fall back to REST
    }
  }
  const res = await client.search("issues", "is:pr is:open author:" + user, { perPage: 100, maxPages, sort: "updated", order: "desc" });
  const items = res.items || [];
  const out = [];
  for (let i = 0; i < items.length; i += 6) {
    const batch = items.slice(i, i + 6);
    const details = await Promise.all(batch.map((it) => normalizePr(client, it)));
    out.push(...details);
  }
  return { total: res.total, prs: out };
}

async function normalizePr(client, it) {
  const repo = repoFromUrl(it.repository_url);
  const [owner, name] = repo.split("/");
  const d = await safe(client.api(`repos/${owner}/${name}/pulls/${it.number}`), null);
  const head = d && d.head ? d.head.sha : null;
  let ci = "unknown";
  if (head) {
    const [checks, status] = await Promise.all([
      safe(client.api(`repos/${owner}/${name}/commits/${head}/check-runs`, { query: { per_page: 100 } }), null),
      safe(client.api(`repos/${owner}/${name}/commits/${head}/status`, { query: { per_page: 100 } }), null),
    ]);
    ci = summarizeCi({
      checkRuns: (checks && checks.check_runs) || [],
      statuses: (status && status.statuses) || [],
    });
    if ((!checks || !status) && ci !== "failing") ci = "unknown";
  }
  const reviews = await safe(client.api(`repos/${owner}/${name}/pulls/${it.number}/reviews`, { query: { per_page: 100 } }), []);
  return {
    repo,
    number: it.number,
    title: it.title,
    url: it.html_url,
    draft: !!(d ? d.draft : it.draft),
    state: it.state,
    createdAt: it.created_at,
    updatedAt: it.updated_at,
    mergeableState: d ? d.mergeable_state : "unknown",
    ci,
    changesRequested: changesRequested(reviews || []),
    review: reviewSummary(reviews || []),
    base: d && d.base ? d.base.ref : undefined,
  };
}

export async function runQueue(client, userInput, { exclude = [], includeOwn = false, now = Date.now() } = {}) {
  const user = parseUser(userInput);
  const { total, prs } = await fetchOpenPrs(client, user);
  const q = buildQueue(prs, { user, exclude, includeOwn, now });
  q.openPrsFound = total;
  q.exclude = exclude;
  q.checkedAt = new Date(now).toISOString();
  return q;
}

export function formatQueue(q, theme = ui) {
  const { c, pill, header, section } = theme;
  const lines = [];
  const statusPill = q.needsAction > 0 ? pill("WARN", `${q.needsAction} NEED ACTION`) : pill("OK", "ALL CLEAR");
  const skipped = q.skippedNonExternal ? ` · ${q.skippedNonExternal} non-external skipped` : "";
  lines.push(header(`@${q.user}`, `${statusPill}  ${c.dim(`${q.total} open external PRs${skipped}`)}`));

  const titles = {
    FAILING_CI: ["Failing CI", "FAIL"],
    CHANGES_REQUESTED: ["Changes Requested", "WARN"],
    CONFLICTS: ["Merge Conflicts", "CONFLICTS"],
    READY_WAITING: ["Ready & Waiting", "OK"],
  };
  for (const g of QUEUE_GROUPS) {
    const [label, kind] = titles[g];
    const items = q.groups[g];
    lines.push("");
    lines.push(`${section(label, items.length)}  ${items.length ? pill(kind, String(items.length)) : ""}`.trimEnd());
    if (!items.length) {
      lines.push(c.dim("  —"));
      continue;
    }
    for (const p of items) {
      lines.push(`  ${c.dim("·")} ${c.bold(`${p.repo}#${p.number}`)} ${truncate(p.title, 76)}${p.draft ? c.dim(" [draft]") : ""}`);
      lines.push(
        `    ${c.dim(`CI ${p.ci} · review ${p.review} · mergeable ${p.mergeableState} · updated ${(p.updatedAt || "").slice(0, 10)}`)}`,
      );
      lines.push(`    ${c.cyan(p.url)}`);
    }
  }
  return lines.join("\n");
}
