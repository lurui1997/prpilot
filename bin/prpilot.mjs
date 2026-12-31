#!/usr/bin/env node
import { parseArgs, HELP } from "../src/args.mjs";
import { defaultClient } from "../src/github.mjs";
import { runDoctor, formatDoctor } from "../src/commands/doctor.mjs";
import { runRadar, formatRadar, parseLangs } from "../src/commands/radar.mjs";
import { runCheck, formatCheck } from "../src/commands/check.mjs";
import { runScout, formatScout } from "../src/commands/scout.mjs";
import { runQueue, formatQueue } from "../src/commands/queue.mjs";
import { generateDashboard, serveDirectory, formatDashboard } from "../src/commands/dashboard.mjs";
import { runInitPages, formatInitPages } from "../src/commands/init-pages.mjs";
import { parseExclude } from "../src/util.mjs";
import { ui } from "../src/ui.mjs";
import { readFileSync } from "node:fs";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

function fail(msg, code = 1) {
  process.stderr.write(ui.c.red("Error: ") + msg + "\n");
  process.exitCode = code;
}

async function main(argv) {
  const { command, positionals, flags, errors } = parseArgs(argv);
  if (flags.version) {
    console.log(VERSION);
    return;
  }
  if (!command || command === "help" || flags.help) {
    console.log(HELP);
    if (errors.length && command !== "help") {
      fail(errors.join("; "));
    }
    return;
  }
  if (errors.length) {
    fail(errors.join("; ") + "\n\nRun `prpilot help` for usage.");
    return;
  }
  const json = !!flags.json;
  const client = defaultClient;

  try {
    if (command === "doctor") {
      const r = await runDoctor(client);
      console.log(json ? JSON.stringify(r, null, 2) : formatDoctor(r));
      if (!r.ready) process.exitCode = 1;
      return;
    }
    if (command === "radar") {
      const r = await runRadar(client, {
        langs: parseLangs(flags.lang),
        topic: flags.topic || "",
        limit: flags.limit || 6,
        minStars: flags["min-stars"] ?? 50,
        maxStars: flags["max-stars"] ?? 50000,
      });
      console.log(json ? JSON.stringify(r, null, 2) : formatRadar(r));
      return;
    }
    if (command === "check") {
      if (!positionals[0]) return fail("check requires <owner/repo>");
      const r = await runCheck(client, positionals[0]);
      console.log(json ? JSON.stringify(r, null, 2) : formatCheck(r));
      return;
    }
    if (command === "scout") {
      if (!positionals[0]) return fail("scout requires <owner/repo>");
      const r = await runScout(client, positionals[0], { limit: flags.limit || 10 });
      console.log(json ? JSON.stringify(r, null, 2) : formatScout(r));
      return;
    }
    if (command === "queue") {
      if (!positionals[0]) return fail("queue requires <github-user>");
      const r = await runQueue(client, positionals[0], {
        exclude: parseExclude(flags.exclude),
        includeOwn: !!flags["include-own"],
      });
      console.log(json ? JSON.stringify(r, null, 2) : formatQueue(r));
      return;
    }
    if (command === "dashboard") {
      if (!positionals[0]) return fail("dashboard requires <github-user>");
      const r = await generateDashboard(client, positionals[0], {
        out: flags.out,
        exclude: parseExclude(flags.exclude),
        includeOwn: !!flags["include-own"],
        tz: flags.tz,
        days: flags.days,
      });
      if (json) console.log(JSON.stringify({ outDir: r.outDir, files: r.files, kpis: r.data.kpis }, null, 2));
      else console.log(formatDashboard(r));
      if (flags.serve) {
        const port = flags.port || 4173;
        const server = await serveDirectory(r.outDir, port);
        console.log(`\nPreview: ${ui.c.cyan(`http://127.0.0.1:${port}/`)}  (Ctrl+C to stop)`);
        const stop = () => server.close(() => process.exit(0));
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
      }
      return;
    }
    if (command === "init-pages") {
      if (!positionals[0]) return fail("init-pages requires <github-user>");
      const r = await runInitPages(positionals[0], {
        out: flags.out || ".github/workflows/prpilot-dashboard.yml",
        exclude: parseExclude(flags.exclude),
        includeOwn: !!flags["include-own"],
        tz: flags.tz || "UTC",
        days: flags.days || 30,
      });
      console.log(json ? JSON.stringify(r, null, 2) : formatInitPages(r));
      return;
    }
  } catch (err) {
    fail(err && err.message ? err.message : String(err));
    if (process.env.PRPILOT_DEBUG) console.error(err);
  }
}

main(process.argv.slice(2));
