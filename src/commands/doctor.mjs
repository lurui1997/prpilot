// `prpilot doctor`: < 2s contributor environment & GitHub readiness check.

import { execFile } from "node:child_process";
import { describeAuth, envToken } from "../github.mjs";
import { ui } from "../ui.mjs";

function execQuick(cmd, args, timeout = 3000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        stdout: (stdout || "").trim(),
        stderr: (stderr || "").trim(),
      });
    });
  });
}

export function parseGhScopes(text) {
  const m = String(text || "").match(/Token scopes:\s*(.+)/i);
  if (!m) return [];
  return m[1]
    .split(",")
    .map((s) => s.replace(/['"`\s]/g, "").trim())
    .filter(Boolean);
}

export function evaluateDoctor(snap) {
  const checks = [];

  // 1. Node.js version
  const major = Number(String(snap.nodeVersion || "").replace(/^v/, "").split(".")[0]) || 0;
  checks.push({
    id: "node",
    label: "Node.js runtime",
    status: major >= 18 ? "PASS" : "FAIL",
    detail: snap.nodeVersion || "unknown",
    hint: major >= 18 ? null : "Upgrade to Node.js >= 18",
  });

  // 2. GitHub auth & scopes
  const auth = snap.auth || { mode: "anonymous", label: "unauthenticated" };
  const scopes = snap.ghScopes || [];
  if (auth.mode === "anonymous") {
    checks.push({
      id: "auth",
      label: "GitHub authentication",
      status: "WARN",
      detail: auth.label,
      hint: "Run `gh auth login` or export GITHUB_TOKEN for 5,000 req/hr",
    });
  } else {
    const hasWorkflow = scopes.includes("workflow");
    const scopeText = scopes.length ? `scopes: ${scopes.join(", ")}` : auth.label;
    checks.push({
      id: "auth",
      label: "GitHub authentication",
      status: "PASS",
      detail: `${auth.mode === "gh" ? "gh CLI" : "env token"} (${scopeText})`,
      hint:
        auth.mode === "gh" && scopes.length > 0 && !hasWorkflow
          ? "workflow scope absent — avoid editing .github/workflows/ in PRs"
          : null,
    });
  }

  // 3. Git identity
  const name = (snap.gitName || "").trim();
  const email = (snap.gitEmail || "").trim();
  if (!name || !email) {
    checks.push({
      id: "git",
      label: "Git commit identity",
      status: "WARN",
      detail: `name=${name || "(unset)"} · email=${email || "(unset)"}`,
      hint: "Set git user.name and user.email (<id>+<user>@users.noreply.github.com)",
    });
  } else if (!/@users\.noreply\.github\.com$/i.test(email)) {
    checks.push({
      id: "git",
      label: "Git commit identity",
      status: "PASS",
      detail: `${name} <${email}>`,
      hint: "Tip: GitHub noreply email (<id>+<user>@users.noreply.github.com) ensures Contributors attribution",
    });
  } else {
    checks.push({
      id: "git",
      label: "Git commit identity",
      status: "PASS",
      detail: `${name} <${email}>`,
      hint: null,
    });
  }

  // 4. Rate limits (REST + GraphQL)
  const rl = snap.rateLimit;
  if (rl && rl.resources) {
    const core = rl.resources.core || {};
    const gql = rl.resources.graphql || {};
    const search = rl.resources.search || {};
    const coreRem = core.remaining ?? 0;
    const coreLim = core.limit ?? 0;
    const gqlRem = gql.remaining ?? 0;
    const gqlLim = gql.limit ?? 0;
    const low = (coreLim > 0 && coreRem < Math.min(100, coreLim * 0.1)) || (gqlLim > 0 && gqlRem < 50);
    const resetIso = core.reset ? new Date(core.reset * 1000).toISOString().replace(".000Z", "Z") : null;
    checks.push({
      id: "rate_limit",
      label: "GitHub API rate limit",
      status: coreRem === 0 ? "FAIL" : low ? "WARN" : "PASS",
      detail: `REST ${coreRem}/${coreLim} · GraphQL ${gqlRem}/${gqlLim} · Search ${search.remaining ?? "?"}/${search.limit ?? "?"}`,
      hint: resetIso ? `Resets at ${resetIso}` : null,
      meta: { core, graphql: gql, search },
    });
  } else {
    checks.push({
      id: "rate_limit",
      label: "GitHub API rate limit",
      status: "WARN",
      detail: "Unable to query /rate_limit",
      hint: "Check network connectivity or GitHub token",
    });
  }

  const hasFail = checks.some((x) => x.status === "FAIL");
  const hasWarn = checks.some((x) => x.status === "WARN");
  return {
    ready: !hasFail,
    status: hasFail ? "FAIL" : hasWarn ? "WARN" : "PASS",
    checks,
    checkedAt: new Date(snap.now || Date.now()).toISOString(),
  };
}

export async function runDoctor(client, { now = Date.now() } = {}) {
  const [auth, ghStatus, gitName, gitEmail, rateLimit] = await Promise.all([
    describeAuth(),
    execQuick("gh", ["auth", "status"]),
    execQuick("git", ["config", "--get", "user.name"]),
    execQuick("git", ["config", "--get", "user.email"]),
    client.api("rate_limit").catch(() => null),
  ]);

  const ghScopes = ghStatus.ok ? parseGhScopes(ghStatus.stdout + "\n" + ghStatus.stderr) : [];
  return evaluateDoctor({
    nodeVersion: process.version,
    auth,
    hasEnvToken: !!envToken(),
    ghScopes,
    gitName: gitName.ok ? gitName.stdout : "",
    gitEmail: gitEmail.ok ? gitEmail.stdout : "",
    rateLimit,
    now,
  });
}

export function formatDoctor(r, theme = ui) {
  const { c, pill, header, columns } = theme;
  const lines = [];
  const overallLabel = r.status === "PASS" ? "READY" : r.status === "WARN" ? "READY WITH NOTES" : "NEEDS ATTENTION";
  lines.push(header("PR Pilot Doctor", pill(r.status, overallLabel)));
  lines.push("");

  const rows = r.checks.map((chk) => [
    pill(chk.status, chk.status),
    c.bold(chk.label),
    chk.detail,
  ]);
  lines.push(...columns(rows, { indent: "  ", gap: 2 }));

  const hints = r.checks.filter((x) => x.hint);
  if (hints.length) {
    lines.push("");
    for (const h of hints) {
      const marker = h.status === "FAIL" ? c.red("!") : h.status === "WARN" ? c.yellow("!") : c.dim("i");
      lines.push(`  ${marker} ${c.dim(h.hint)}`);
    }
  }
  return lines.join("\n");
}
