// prpilot check <owner/repo>: battle-tested 5-point API pre-flight check.
//   1) external PR merge velocity (14 days, non-maintainer, non-bot authors)
//   2) CLA / ICLA / discussion-first gates
//   3) open PR competition & backlog ratio
//   4) workflow / CI friction
//   5) verdict: FAST_MERGE | CAUTIOUS | AVOID with a 0–100 score

import { isBot, daysAgoIso, ageDays, clamp, round, parseRepo, color } from "../util.mjs";
import { ui } from "../ui.mjs";

export const GATE_PATTERNS = [
  { id: "cla-assistant", label: "CLA assistant bot", re: /cla[-\s]?assistant|contributor-assistant\/cla/i, hard: true },
  { id: "easycla", label: "EasyCLA", re: /easycla|linux foundation cla/i, hard: true },
  { id: "google-cla", label: "Google CLA", re: /cla\.developers\.google\.com|google cla|google's cla/i, hard: true },
  { id: "cla-required", label: "CLA / ICLA required", re: /\b(i?cla)\b[^\n]{0,80}(sign|required|agree|must)|(sign|required|must)[^\n]{0,80}\b(i?cla)\b|contributor licen[cs]e agreement/i, hard: true },
  { id: "discussion-first", label: "discussion-first policy", re: /(discuss|discussion)[^\n]{0,60}(first|before|prior)|before (opening|submitting|creating) (a |any )?(pull request|pr)\b|open an issue (first|before)|no longer accept(ing)? (pull requests|prs)|(not|won't|will not|don't|do not|cannot|can't|unable to) accept (pull requests|prs)|discussed (with (us|the maintainers|maintainers) )?first|without (prior |previous |first )?(discussing|discussion)|prior (discussion|approval) (is )?required|do not (open|submit) (a |pull requests|prs)[^\n]{0,40}without/i, hard: true },
  { id: "assignment-first", label: "assignment required before PR", re: /(assign(ed)? (yourself|the issue)|ask to be assigned|wait (to be|until you are) assigned)[^\n]{0,60}(before|prior)/i, hard: false },
];

export const DCO_PATTERN = /\bdco\b|developer certificate of origin|signed-off-by/i;

/** Detect gate signals in a piece of text. Returns matched gate descriptors. */
export function detectGates(text, source = "text") {
  if (!text) return [];
  const hits = [];
  for (const p of GATE_PATTERNS) {
    const m = String(text).match(p.re);
    if (m) {
      const idx = Math.max(0, m.index - 60);
      hits.push({ id: p.id, label: p.label, hard: p.hard, source, excerpt: String(text).slice(idx, m.index + m[0].length + 60).replace(/\s+/g, " ").trim() });
    }
  }
  return hits;
}

const MAINTAINER_ASSOC = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/**
 * Pure scoring. Input is a normalized snapshot:
 * {
 *   repo: { full_name, archived, fork, pushed_at, open_issues_count, ownerLogin },
 *   mergedRecent: [{ user, author_association, merged_at, created_at }],   // merged PRs, last 14d
 *   openPrs: [{ user, author_association, created_at }],
 *   docs: [{ path, text }],
 *   closedPrComments: [{ body, user, author_association }],
 *   workflows: [{ name, path, state }],
 *   runs: [{ conclusion, event }],
 *   now
 * }
 */
export function scoreRepo(snap) {
  const now = snap.now ?? Date.now();
  const repo = snap.repo || {};
  const ownerLogin = String(repo.ownerLogin || (repo.full_name || "").split("/")[0] || "").toLowerCase();
  const reasons = [];
  const warnings = [];

  // ---- 1) External merge velocity ----
  const merged = snap.mergedRecent || [];
  const mergedCount = snap.mergedTotal ?? merged.length;
  const externalMerged = merged.filter((p) => {
    const login = String((p.user && p.user.login) || "").toLowerCase();
    if (!login || login === ownerLogin) return false;
    if (isBot(p.user)) return false;
    if (MAINTAINER_ASSOC.has(p.author_association)) return false;
    return true;
  });
  const latencies = externalMerged
    .filter((p) => p.merged_at && p.created_at)
    .map((p) => (new Date(p.merged_at) - new Date(p.created_at)) / 86400000)
    .sort((a, b) => a - b);
  const medianLatency = latencies.length ? latencies[Math.floor(latencies.length / 2)] : null;
  const extCount = externalMerged.length;
  let velocityScore;
  if (extCount >= 10) velocityScore = 35;
  else if (extCount >= 5) velocityScore = 30;
  else if (extCount >= 3) velocityScore = 24;
  else if (extCount >= 1) velocityScore = 15;
  else velocityScore = mergedCount > 0 ? 6 : 2;
  if (medianLatency !== null && medianLatency <= 3 && extCount >= 1) velocityScore = Math.min(35, velocityScore + 0);
  if (medianLatency !== null && medianLatency > 21) velocityScore = Math.max(0, velocityScore - 5);
  const velocity = {
    windowDays: 14,
    mergedTotal: mergedCount,
    externalMerged: extCount,
    externalAuthors: new Set(externalMerged.map((p) => p.user.login.toLowerCase())).size,
    medianDaysToMerge: medianLatency === null ? null : round(medianLatency, 1),
    score: velocityScore,
    max: 35,
  };
  if (extCount === 0) reasons.push(`No external (non-maintainer, non-bot) PRs merged in the last 14 days (${mergedCount} merged in total)`);
  else reasons.push(`${extCount} external PR(s) by ${velocity.externalAuthors} contributor(s) merged in the last 14 days${medianLatency !== null ? `, median ${round(medianLatency, 1)}d to merge` : ""}${mergedCount > merged.length ? ` (sampled ${merged.length} of ${mergedCount})` : ""}`);

  // ---- 2) CLA / discussion-first gates ----
  const gateHits = [];
  let dco = false;
  for (const d of snap.docs || []) {
    gateHits.push(...detectGates(d.text, d.path));
    if (DCO_PATTERN.test(d.text || "")) dco = true;
  }
  const commentHits = [];
  for (const c of snap.closedPrComments || []) {
    const fromBot = isBot(c.user);
    const fromMaintainer = MAINTAINER_ASSOC.has(c.author_association);
    if (!fromBot && !fromMaintainer && !c.fromOther) continue;
    const hits = detectGates(c.body, "closed PR comment");
    // Comment mentions of "CLA" alone are noisy; keep bot/maintainer hits.
    commentHits.push(...hits);
    if (/cla/i.test(String((c.user && c.user.login) || "")) && fromBot) {
      commentHits.push({ id: "cla-bot-comment", label: "CLA bot commented on a closed PR", hard: true, source: "closed PR comment", excerpt: String(c.user.login) });
    }
  }
  const allHits = [...gateHits, ...commentHits];
  const uniqueGates = [];
  for (const h of allHits) if (!uniqueGates.some((g) => g.id === h.id)) uniqueGates.push(h);
  const hardGate = uniqueGates.some((g) => g.hard);
  const softGate = uniqueGates.some((g) => !g.hard);
  let gateScore = 25;
  if (hardGate) gateScore = 0;
  else if (softGate) gateScore = 12;
  if (dco && !hardGate) gateScore = Math.max(0, gateScore - 3);
  const gates = {
    detected: uniqueGates.map(({ id, label, hard, source, excerpt }) => ({ id, label, hard, source, excerpt })),
    hardGate,
    dco,
    score: gateScore,
    max: 25,
  };
  if (uniqueGates.length) reasons.push(`Gate signals: ${uniqueGates.map((g) => `${g.label} (${g.source})`).join("; ")}`);
  else reasons.push(`No CLA / discussion-first gate found in contributing docs, PR template or recent closed-PR comments${dco ? " (DCO sign-off mentioned)" : ""}`);

  // ---- 3) Competition & backlog ----
  const openPrs = snap.openPrs || [];
  const externalOpen = openPrs.filter((p) => {
    const login = String((p.user && p.user.login) || "").toLowerCase();
    return login && login !== ownerLogin && !isBot(p.user) && !MAINTAINER_ASSOC.has(p.author_association);
  });
  const staleOpen = openPrs.filter((p) => ageDays(p.created_at, now) > 30).length;
  const openCount = snap.openTotal ?? openPrs.length;
  const backlogRatio = openCount / Math.max(1, mergedCount);
  let competitionScore;
  if (openCount <= 5) competitionScore = 20;
  else if (backlogRatio <= 1) competitionScore = 18;
  else if (backlogRatio <= 2) competitionScore = 14;
  else if (backlogRatio <= 4) competitionScore = 9;
  else if (backlogRatio <= 8) competitionScore = 5;
  else competitionScore = 2;
  if (openCount > 50 && backlogRatio > 4) competitionScore = Math.min(competitionScore, 3);
  const competition = {
    openPrs: openCount,
    externalOpenPrs: externalOpen.length,
    staleOpenPrs: staleOpen,
    mergedLast14d: mergedCount,
    backlogRatio: round(backlogRatio, 2),
    score: competitionScore,
    max: 20,
  };
  reasons.push(`${openCount} open PR(s) vs ${mergedCount} merged in 14 days (backlog ratio ${round(backlogRatio, 2)}; ${staleOpen} open > 30 days)`);

  // ---- 4) Workflow / CI friction ----
  const runs = snap.runs || [];
  const workflows = (snap.workflows || []).filter((w) => !w.state || w.state === "active");
  const actionRequired = runs.filter((r) => r.conclusion === "action_required").length;
  const failed = runs.filter((r) => r.conclusion === "failure" || r.conclusion === "timed_out").length;
  const completed = runs.filter((r) => r.conclusion).length;
  const failRate = completed ? failed / completed : 0;
  let frictionScore = 20;
  const frictionNotes = [];
  if (actionRequired > 0) {
    frictionScore -= actionRequired >= 3 ? 10 : 6;
    frictionNotes.push(`${actionRequired} recent run(s) stuck in action_required (maintainer approval needed for fork workflows)`);
  }
  if (workflows.length > 25) {
    frictionScore -= 5;
    frictionNotes.push(`${workflows.length} active workflows (heavy CI matrix)`);
  } else if (workflows.length > 12) {
    frictionScore -= 2;
    frictionNotes.push(`${workflows.length} active workflows`);
  }
  if (completed >= 5 && failRate > 0.5) {
    frictionScore -= 4;
    frictionNotes.push(`${Math.round(failRate * 100)}% of recent workflow runs failed (flaky or strict CI)`);
  }
  frictionScore = clamp(frictionScore, 0, 20);
  const friction = {
    activeWorkflows: workflows.length,
    recentRuns: runs.length,
    actionRequired,
    failureRate: round(failRate, 2),
    notes: frictionNotes,
    score: frictionScore,
    max: 20,
  };
  reasons.push(frictionNotes.length ? `CI friction: ${frictionNotes.join("; ")}` : `No notable CI friction (${workflows.length} active workflow(s), ${actionRequired} action_required run(s))`);

  // ---- 5) Verdict ----
  let score = velocityScore + gateScore + competitionScore + frictionScore;
  if (repo.archived) {
    score = 0;
    reasons.unshift("Repository is archived (read-only)");
  }
  if (repo.disabled) {
    score = 0;
    reasons.unshift("Repository is disabled");
  }
  const pushedAge = ageDays(repo.pushed_at, now);
  if (pushedAge > 180) {
    score -= 15;
    warnings.push(`No pushes in ${Math.round(pushedAge)} days (possibly unmaintained)`);
  }
  score = Math.round(clamp(score, 0, 100));

  let verdict;
  if (repo.archived || repo.disabled) verdict = "AVOID";
  else if (hardGate) verdict = score >= 45 ? "CAUTIOUS" : "AVOID";
  else if (score >= 70 && extCount >= 3) verdict = "FAST_MERGE";
  else if (score >= 45) verdict = "CAUTIOUS";
  else verdict = "AVOID";
  if (hardGate && verdict !== "AVOID") warnings.push("Hard gate detected: discuss with maintainers / sign the CLA before opening a PR");
  if (verdict === "FAST_MERGE" ) {
    // ok
  } else if (score >= 70 && extCount < 3 && !hardGate) {
    warnings.push("Score is high but fewer than 3 external merges in 14 days, so the verdict stays CAUTIOUS");
  }

  return {
    repository: repo.full_name,
    verdict,
    score,
    reasons,
    warnings,
    checks: { velocity, gates, competition, friction },
  };
}

async function safe(promise, fallback) {
  try {
    return await promise;
  } catch (err) {
    if (err && err.rateLimited) throw err;
    return fallback;
  }
}

export async function collectCheckSnapshot(client, ownerRepo, { now = Date.now() } = {}) {
  const { owner, repo } = parseRepo(ownerRepo);
  const meta = await client.api(`repos/${owner}/${repo}`);
  const since = daysAgoIso(14, now);

  const [mergedSearch, pulls, workflowsResp, runsResp] = await Promise.all([
    safe(client.search("issues", `repo:${owner}/${repo} is:pr is:merged merged:>=${since}`, { perPage: 100, maxPages: 2 }), { items: [], total: 0 }),
    safe(client.paginate(`repos/${owner}/${repo}/pulls`, { query: { state: "open" }, maxPages: 3 }), []),
    safe(client.api(`repos/${owner}/${repo}/actions/workflows`, { query: { per_page: 100 } }), { workflows: [] }),
    safe(client.api(`repos/${owner}/${repo}/actions/runs`, { query: { per_page: 50 } }), { workflow_runs: [] }),
  ]);

  // Search results already carry user, author_association, created_at and pull_request.merged_at.
  const mergedRecent = (mergedSearch.items || []).map((it) => ({
    user: it.user,
    author_association: it.author_association,
    created_at: it.created_at,
    merged_at: (it.pull_request && it.pull_request.merged_at) || it.closed_at,
  }));
  const mergedTotal = mergedSearch.total ?? mergedRecent.length;
  const openSearch = await safe(client.search("issues", "repo:" + owner + "/" + repo + " is:pr is:open", { perPage: 100, maxPages: 3 }), null);
  const openItems = openSearch ? openSearch.items || [] : pulls || [];
  const openTotal = openSearch ? openSearch.total : openItems.length;

  const docPaths = [
    "CONTRIBUTING.md",
    ".github/CONTRIBUTING.md",
    "docs/CONTRIBUTING.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    ".github/pull_request_template.md",
    "PULL_REQUEST_TEMPLATE.md",
    "docs/pull_request_template.md",
  ];
  const docs = [];
  const docTexts = await Promise.all(docPaths.map((p) => safe(client.getFileText(owner, repo, p), null)));
  docTexts.forEach((text, i) => {
    if (text) docs.push({ path: docPaths[i], text });
  });
  const tplDir = await safe(client.listDir(owner, repo, ".github/PULL_REQUEST_TEMPLATE"), null);
  if (Array.isArray(tplDir)) {
    for (const f of tplDir.slice(0, 3)) {
      const text = await safe(client.getFileText(owner, repo, f.path), null);
      if (text) docs.push({ path: f.path, text });
    }
  }

  // Recently closed-unmerged PRs: maintainer closing comments often reveal CLA / discussion-first gates.
  const unmerged = await safe(client.search("issues", "repo:" + owner + "/" + repo + " is:pr is:closed is:unmerged", { perPage: 15, maxPages: 1, sort: "updated", order: "desc" }), { items: [] });
  const closedSample = (unmerged.items || []).slice(0, 12);
  const closedPrComments = [];
  const commentLists = await Promise.all(
    closedSample.map((p) => safe(client.api("repos/" + owner + "/" + repo + "/issues/" + p.number + "/comments", { query: { per_page: 30 } }), [])),
  );
  closedSample.forEach((p, i) => {
    const author = String((p.user && p.user.login) || "").toLowerCase();
    for (const c of commentLists[i] || []) {
      const who = String((c.user && c.user.login) || "").toLowerCase();
      // Keep comments from maintainers, bots (CLA bots) and anyone other than the PR author.
      if (who && who !== author) closedPrComments.push({ body: c.body, user: c.user, author_association: c.author_association, fromOther: true });
    }
  });

  return {
    repo: {
      full_name: meta.full_name,
      archived: !!meta.archived,
      disabled: !!meta.disabled,
      fork: !!meta.fork,
      pushed_at: meta.pushed_at,
      stars: meta.stargazers_count,
      ownerLogin: meta.owner && meta.owner.login,
      defaultBranch: meta.default_branch,
    },
    mergedRecent,
    mergedTotal,
    openTotal,
    openPrs: openItems.map((p) => ({ user: p.user, author_association: p.author_association, created_at: p.created_at })),
    docs,
    closedPrComments,
    workflows: (workflowsResp && workflowsResp.workflows) || [],
    runs: ((runsResp && runsResp.workflow_runs) || []).map((r) => ({ conclusion: r.conclusion, event: r.event, status: r.status })),
    now,
  };
}

export async function runCheck(client, ownerRepo, opts = {}) {
  const snap = await collectCheckSnapshot(client, ownerRepo, opts);
  const result = scoreRepo(snap);
  result.stars = snap.repo.stars;
  result.defaultBranch = snap.repo.defaultBranch;
  result.checkedAt = new Date(snap.now).toISOString();
  return result;
}

export function formatCheck(r, theme = ui) {
  const { c, pill, scoreBar, header, section, columns } = theme;
  const lines = [];
  const meta = [
    r.stars != null ? `★${r.stars}` : null,
    r.defaultBranch ? `branch:${r.defaultBranch}` : null,
  ].filter(Boolean).join(" · ");
  lines.push(header(r.repository, `${pill(r.verdict)}  ${scoreBar(r.score, 100, 10)}${meta ? "  " + c.dim(meta) : ""}`));
  lines.push("");

  const k = r.checks;
  lines.push(section("5-Point Pre-Flight Checks"));
  const rows = [
    [
      c.dim("1."),
      c.bold("External merge velocity"),
      scoreBar(k.velocity.score, k.velocity.max, 6),
      c.dim(`${k.velocity.externalMerged} external / 14d (${k.velocity.mergedTotal} total)`),
    ],
    [
      c.dim("2."),
      c.bold("CLA & discussion gates"),
      scoreBar(k.gates.score, k.gates.max, 6),
      k.gates.detected.length
        ? c.yellow(k.gates.detected.map((g) => g.label).join(", "))
        : c.dim("none detected"),
    ],
    [
      c.dim("3."),
      c.bold("Competition & backlog"),
      scoreBar(k.competition.score, k.competition.max, 6),
      c.dim(`${k.competition.openPrs} open PRs · backlog ratio ${k.competition.backlogRatio}`),
    ],
    [
      c.dim("4."),
      c.bold("Workflow & CI friction"),
      scoreBar(k.friction.score, k.friction.max, 6),
      c.dim(`${k.friction.activeWorkflows} active workflows · ${k.friction.actionRequired} action_required`),
    ],
  ];
  lines.push(...columns(rows, { indent: "  ", gap: 2 }));

  if (r.reasons.length || r.warnings.length) {
    lines.push("");
    lines.push(section("Signals"));
    for (const reason of r.reasons) lines.push(`  ${c.dim("·")} ${reason}`);
    for (const w of r.warnings) lines.push(`  ${c.yellow("!")} ${w}`);
  }
  return lines.join("\n");
}
