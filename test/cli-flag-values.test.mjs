import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../src/args.mjs";

test("boolean CLI options accept only explicit boolean values", () => {
  assert.deepEqual(parseArgs(["doctor", "--json"]).errors, []);
  assert.equal(parseArgs(["doctor", "--json=true"]).flags.json, true);
  assert.equal(parseArgs(["doctor", "--json=false"]).flags.json, false);
  for (const value of ["treu", "", "0"]) {
    assert.match(parseArgs(["doctor", "--json=" + value]).errors.join(" "), /--json must be true or false/);
  }
});

test("value CLI options reject empty inline values", () => {
  for (const name of ["out", "tz", "lang", "topic", "limit"]) {
    assert.match(parseArgs(["dashboard", "user", "--" + name + "="]).errors.join(" "), new RegExp("--" + name + " requires a value"));
  }
  assert.deepEqual(parseArgs(["dashboard", "user", "--out", "-"]).errors, []);
  assert.deepEqual(parseArgs(["queue", "user", "--exclude="]).errors, []);
});
