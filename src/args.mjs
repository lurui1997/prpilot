// Minimal CLI argument parser (zero dependencies).

export const COMMANDS = ["doctor", "radar", "check", "scout", "queue", "dashboard", "init-pages", "help"];

const BOOLEAN_FLAGS = new Set(["json", "serve", "help", "version", "include-own"]);
const VALUE_FLAGS = new Set([
  "limit",
  "out",
  "exclude",
  "port",
  "tz",
  "days",
  "lang",
  "topic",
  "min-stars",
  "max-stars",
]);

const ALIASES = { h: "help", v: "version", o: "out", n: "limit", p: "port" };

/**
 * Parse argv (without node and script).
 * Returns { command, positionals, flags, errors }.
 */
export function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  const errors = [];
  let command = null;
  const list = [...argv];
  for (let i = 0; i < list.length; i++) {
    const tok = list[i];
    if (tok === "--") {
      positionals.push(...list.slice(i + 1));
      break;
    }
    if (tok.startsWith("-") && tok !== "-") {
      let name = tok.replace(/^--?/, "");
      let value;
      const eq = name.indexOf("=");
      if (eq !== -1) {
        value = name.slice(eq + 1);
        name = name.slice(0, eq);
      }
      if (ALIASES[name]) name = ALIASES[name];
      if (BOOLEAN_FLAGS.has(name)) {
        if (value !== undefined && value !== "true" && value !== "false") {
          errors.push(`--${name} must be true or false`);
          continue;
        }
        flags[name] = value === undefined ? true : value !== "false";
      } else if (VALUE_FLAGS.has(name)) {
        if (value === undefined) {
          value = list[i + 1];
          if (value === undefined || (value.startsWith("-") && value !== "-")) {
            errors.push(`--${name} requires a value`);
            continue;
          }
          i++;
        }
        if (name !== "exclude" && value.trim() === "") {
          errors.push(`--${name} requires a value`);
          continue;
        }
        flags[name] = value;
      } else {
        errors.push(`Unknown option: ${tok}`);
      }
      continue;
    }
    if (command === null) command = tok;
    else positionals.push(tok);
  }
  if (flags.help && command === null) command = "help";
  if (command && !COMMANDS.includes(command)) errors.push(`Unknown command: ${command}`);

  if (flags.limit !== undefined) {
    const n = Number(flags.limit);
    if (!Number.isInteger(n) || n < 1 || n > 100) errors.push("--limit must be an integer between 1 and 100");
    else flags.limit = n;
  }
  if (flags.port !== undefined) {
    const n = Number(flags.port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) errors.push("--port must be an integer between 1 and 65535");
    else flags.port = n;
  }
  if (flags.days !== undefined) {
    const n = Number(flags.days);
    if (!Number.isInteger(n) || n < 1 || n > 365) errors.push("--days must be an integer between 1 and 365");
    else flags.days = n;
  }
  if (flags["min-stars"] !== undefined) {
    const n = Number(flags["min-stars"]);
    if (!Number.isInteger(n) || n < 0) errors.push("--min-stars must be a non-negative integer");
    else flags["min-stars"] = n;
  }
  if (flags["max-stars"] !== undefined) {
    const n = Number(flags["max-stars"]);
    if (!Number.isInteger(n) || n < 1) errors.push("--max-stars must be a positive integer");
    else flags["max-stars"] = n;
  }
  if (
    typeof flags["min-stars"] === "number" &&
    typeof flags["max-stars"] === "number" &&
    flags["min-stars"] > flags["max-stars"]
  ) {
    errors.push("--min-stars must not be greater than --max-stars");
  }
  if (flags.tz !== undefined) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: flags.tz });
    } catch {
      errors.push(`Unknown time zone: ${flags.tz}`);
    }
  }
  return { command, positionals, flags, errors };
}

export const HELP = `prpilot — open-source PR contribution pilot (zero dependencies)

Usage:
  prpilot doctor [--json]
  prpilot radar [--lang python,go,rust,typescript] [--topic ai] [--limit 6] [--json]
  prpilot check <owner/repo> [--json]
  prpilot scout <owner/repo> [--limit 10] [--json]
  prpilot queue <github-user> [--exclude owner1,owner2] [--include-own] [--json]
  prpilot dashboard <github-user> [--out ./dist-dashboard] [--exclude owner1,owner2]
                                  [--include-own] [--tz UTC] [--days 30] [--serve] [--port 4173] [--json]
  prpilot init-pages <github-user> [--out .github/workflows/prpilot-dashboard.yml]
                                   [--exclude owner1,owner2] [--include-own] [--tz UTC] [--days 30] [--json]
  prpilot help | --version

Commands:
  doctor      Verify local Node.js, gh auth/scopes, git identity, and API rate limits.
  radar       Discover active, fast-merging repos across languages & topics.
  check       5-point pre-flight check of a repository before you invest time.
  scout       Find unassigned, zero-competition open bug / good-first issues.
  queue       P0 audit of open external PRs: failing CI, changes requested, conflicts.
  dashboard   Generate a static, responsive PR dashboard (index.html + data.json).
  init-pages  Write a GitHub Actions workflow to auto-publish your dashboard to GitHub Pages.

Auth:
  Uses \`gh api\` when the GitHub CLI is authenticated, otherwise GITHUB_TOKEN or
  GH_TOKEN via fetch, otherwise unauthenticated public reads (60 requests/hour).

Options:
  --json              Print machine-readable JSON
  --lang <list>       Comma-separated languages for radar (default python,go,rust,typescript)
  --topic <slug>      GitHub topic filter for radar (e.g. ai, cli, devtools)
  --min-stars <n>     Minimum stars for radar (default 50)
  --max-stars <n>     Maximum stars for radar (default 50000)
  --limit <n>         Max results for radar/scout
  --exclude <owners>  Comma-separated repo owners to treat as non-external
  --include-own       Include PRs to the user's own repositories
  --out <path>        Output directory (dashboard) or YAML path (init-pages)
  --tz <IANA>         Time zone for dashboard dates (default UTC)
  --days <n>          Window length in days for dashboard (default 30)
  --serve             Start a local HTTP preview server after building dashboard
  --port <n>          Port for --serve (default 4173)
  -v, --version       Print version
  -h, --help          Show this help
`;
