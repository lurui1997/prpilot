// prpilot scout <owner/repo>: find unassigned, zero-competition bug / good-first issues.

import { isBot, ageDays, round, parseRepo, truncate, color } from "../util.mjs";
import { ui } from "../ui.mjs";

const GOOD_LABEL = /good[\s-]?first[\s-]?issue|good[\s-]?first[\s-]?bug|beginner|easy|starter|help[\s-]?wanted|up[\s-]?for[\s-]?grabs|contributions?[\s-]?welcome/i;
const BUG_LABEL = /\bbug\b|defect|regression|\bfix\b|crash|error/i;
const FEATURE_LABEL = /enhancement|feature|proposal|rfc|discussion|question|design|epic/i;
const BLOCKED_LABEL = /wontfix|won't fix|invalid|duplicate|blocked|stale|needs?[\s-]?(discussion|design|decision|triage|info|reproduction)|on[\s-]?hold|question/i;
const CLAIM_RE = /\b(i('| a)?m working on|i will work on|i'll (work on|take|fix)|working on (this|it)|can i (work on|take|be assigned)|could i (work on|take)|please assign|assign (this )?to me|i'd like to (work|take)|i would like to (work|take)|take this (issue|one)|claim(ing)? this)\b/i;

export function labelNames(issue) {
  return (issue.labels || []).map((l) => (typeof l === "string" ? l : l.name || "")).filter(Boolean);
}

/** Issue numbers referenced by open PRs via closing keywords or plain mentions. */
export function referencedIssues(prs) {
  const refs = new Map(); // issue number -> [pr numbers]
  const re = /(?:^|[^\w/])(?:(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|ref(?:erence)?s?|related(?:\s+to)?|addresses)\s*:?\s*)?#(\d+)\b/gi;
  for (const pr of prs || []) {
    const text = `${pr.title || ""}\n${pr.body || ""}`;
    const seen = new Set();
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      const n = Number(m[1]);
      if (n === pr.number || seen.has(n)) continue;
      seen.add(n);
      if (!refs.has(n)) refs.set(n, []);
      refs.get(n).push(pr.number);
    }
    // Branch names like "fix-123-foo" are weak signals; skip.
  }
  return refs;
}

export function clarityScore(issue) {
  const body = String(issue.body || "");
  let s = 0;
  if (body.length >= 80) s += 8;
  if (body.length >= 300) s += 6;
  if (body.length >= 800) s += 3;
  if (/```/.test(body)) s += 5; // code / repro snippet
  if (/repro|steps to|expected|actual|steps:/i.test(body)) s += 6;
  if (/\b(version|environment|os)\b/i.test(body)) s += 2;
  const title = String(issue.title || "");
  if (title.length >= 15 && title.length <= 120) s += 4;
  if (/\.(m?js|ts|tsx|py|go|rs|java|rb|c|cpp|css|html|json|ya?ml)\b|\w+\(\)|\/[\w-]+\//.test(title + body)) s += 3;
  return Math.min(35, s);
}

export function freshnessScore(issue, now = Date.now()) {
  const age = ageDays(issue.created_at, now);
  const upd = ageDays(issue.updated_at, now);
  let s = 0;
  if (age <= 7) s += 20;
  else if (age <= 30) s += 16;
  else if (age <= 90) s += 11;
  else if (age <= 365) s += 6;
  else s += 2;
  if (upd <= 14) s += 5;
  return Math.min(25, s);
}

/**
 * Pure filtering + ranking.
 * issues: open issues (may include PRs, which are skipped)
 * openPrs: open PRs ({number,title,body})
 * linkedPrs: optional Map/object issueNumber -> [{number, state}] from timeline cross references
 * commentsByIssue: optional object issueNumber -> comments [{body,user}]
 */
export function rankIssues({ issues, openPrs = [], linked = {}, commentsByIssue = {}, now = Date.now(), limit = 10, includeAll = false }) {
  const refs = referencedIssues(openPrs);
  const openPrNumbers = new Set(openPrs.map((p) => p.number));
  const rejected = [];
  const candidates = [];

  for (const issue of issues || []) {
    if (issue.pull_request) continue;
    const labels = labelNames(issue);
    const reasons = [];
    if (issue.state && issue.state !== "open") reasons.push("not open");
    if (issue.locked) reasons.push("locked");
    const assignees = issue.assignees && issue.assignees.length ? issue.assignees : issue.assignee ? [issue.assignee] : [];
    if (assignees.length) reasons.push(`assigned to ${assignees.map((a) => a.login || a).join(", ")}`);
    const blocked = labels.filter((l) => BLOCKED_LABEL.test(l));
    if (blocked.length) reasons.push(`label ${blocked.join("/")}`);

    const competitors = new Set(refs.get(issue.number) || []);
    for (const l of linked[issue.number] || linked[String(issue.number)] || []) {
      if (!l.state || l.state === "open") competitors.add(l.number);
    }
    if (competitors.size) reasons.push(`linked open PR(s): ${[...competitors].map((n) => "#" + n).join(", ")}`);

    const comments = commentsByIssue[issue.number] || commentsByIssue[String(issue.number)] || [];
    const claims = comments.filter((c) => CLAIM_RE.test(String(c.body || "")) && !isBot(c.user));
    if (claims.length) reasons.push(`claimed in comments by ${[...new Set(claims.map((c) => (c.user && c.user.login) || "?"))].join(", ")}`);

    const isGood = labels.some((l) => GOOD_LABEL.test(l));
    const isBug = labels.some((l) => BUG_LABEL.test(l)) || /\b(bug|fix|crash|error|fail|broken|incorrect|wrong)\b/i.test(issue.title || "");
    const isFeature = labels.some((l) => FEATURE_LABEL.test(l));
    if (!includeAll && !isGood && !isBug) reasons.push("not a bug / good-first-issue");

    if (reasons.length) {
      rejected.push({ number: issue.number, title: issue.title, reasons });
      continue;
    }

    let score = clarityScore(issue) + freshnessScore(issue, now);
    if (isGood) score += 20;
    if (isBug) score += 12;
    if (isFeature && !isBug && !isGood) score -= 6;
    const cc = issue.comments || 0;
    if (cc === 0) score += 8;
    else if (cc <= 3) score += 5;
    else if (cc <= 8) score += 1;
    else score -= 4;
    score = Math.max(0, Math.min(100, Math.round(score)));

    candidates.push({
      number: issue.number,
      title: issue.title,
      url: issue.html_url,
      labels,
      kind: isGood ? "good-first-issue" : isBug ? "bug" : "other",
      comments: cc,
      createdAt: issue.created_at,
      updatedAt: issue.updated_at,
      ageDays: round(ageDays(issue.created_at, now), 1),
      score,
    });
  }
  candidates.sort((a, b) => b.score - a.score || new Date(b.created_at) - new Date(a.created_at));
  return { candidates: candidates.slice(0, limit), totalCandidates: candidates.length, rejected };
}

async function safe(p, fallback) {
  try {
    return await p;
  } catch (err) {
    if (err && err.rateLimited) throw err;
    return fallback;
  }
}

export async function runScout(client, ownerRepo, { limit = 10, now = Date.now(), includeAll = false } = {}) {
  const { owner, repo, full } = parseRepo(ownerRepo);
  const [rawIssues, pulls] = await Promise.all([
    client.paginate(`repos/${owner}/${repo}/issues`, { query: { state: "open", sort: "created", direction: "desc" }, maxPages: 3 }),
    safe(client.paginate(`repos/${owner}/${repo}/pulls`, { query: { state: "open" }, maxPages: 3 }), []),
  ]);
  const issues = rawIssues.filter((i) => !i.pull_request);
  const openPrs = (pulls || []).map((p) => ({ number: p.number, title: p.title, body: p.body }));

  // Pre-filter cheaply, then inspect timelines of the most promising issues for cross-referenced PRs.
  const prelim = rankIssues({ issues, openPrs, now, limit: 40, includeAll });
  const inspect = prelim.candidates.slice(0, Math.max(limit * 2, 15));
  const linked = {};
  const commentsByIssue = {};
  for (let i = 0; i < inspect.length; i += 5) {
    await Promise.all(
      inspect.slice(i, i + 5).map(async (c) => {
        const timeline = await safe(
          client.api(`repos/${owner}/${repo}/issues/${c.number}/timeline`, { query: { per_page: 100 } }),
          [],
        );
        const links = [];
        for (const ev of timeline || []) {
          if (ev.event === "cross-referenced" && ev.source && ev.source.issue && ev.source.issue.pull_request) {
            links.push({ number: ev.source.issue.number, state: ev.source.issue.state });
          }
          if (ev.event === "connected" || ev.event === "referenced") {
            // "connected" means a PR was linked via closing keyword; its state needs a lookup, treat as competition if PR still open.
          }
        }
        linked[c.number] = links;
        if (c.comments > 0) {
          commentsByIssue[c.number] = await safe(
            client.api(`repos/${owner}/${repo}/issues/${c.number}/comments`, { query: { per_page: 50 } }),
            [],
          );
        }
      }),
    );
  }
  const final = rankIssues({ issues, openPrs, linked, commentsByIssue, now, limit, includeAll });
  return {
    repository: full,
    scannedIssues: issues.length,
    openPrs: openPrs.length,
    totalCandidates: final.totalCandidates,
    candidates: final.candidates,
    rejectedCount: final.rejected.length,
  };
}

export function formatScout(r, theme = ui) {
  const { c, pill, scoreBar, header, section } = theme;
  const lines = [];
  lines.push(
    header(
      r.repository,
      `${pill(r.candidates.length ? "OK" : "WARN", `${r.candidates.length} CANDIDATES`)}  ${c.dim(`of ${r.totalCandidates} matched · ${r.scannedIssues} open issues scanned`)}`,
    ),
  );
  lines.push("");
  if (!r.candidates.length) {
    lines.push(c.dim("  No unassigned, zero-competition bug / good-first issues found."));
    return lines.join("\n");
  }
  lines.push(section("Zero-Competition Issues", r.candidates.length));
  r.candidates.forEach((x, i) => {
    lines.push(
      `  ${c.dim(String(i + 1).padStart(2) + ".")} ${scoreBar(x.score, 100, 6)}  ${c.bold("#" + x.number)} ${truncate(x.title, 78)}`,
    );
    const meta = [
      x.kind,
      `${x.ageDays}d old`,
      `${x.comments} comment${x.comments === 1 ? "" : "s"}`,
      x.labels.length ? x.labels.slice(0, 4).join(", ") : null,
    ].filter(Boolean).join(" · ");
    lines.push(`      ${c.dim(meta)}`);
    lines.push(`      ${c.cyan(x.url || "")}`);
  });
  return lines.join("\n");
}
