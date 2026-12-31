import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../src/args.mjs";

test("star range rejects reversed bounds and accepts ordered bounds", () => {
  assert.match(parseArgs(["radar", "--min-stars", "100", "--max-stars", "10"]).errors.join(" "), /--min-stars must not be greater/);
  assert.deepEqual(parseArgs(["radar", "--min-stars", "10", "--max-stars", "10"]).errors, []);
  assert.deepEqual(parseArgs(["radar", "--min-stars", "0", "--max-stars", "10"]).errors, []);
  assert.deepEqual(parseArgs(["radar", "--min-stars", "100"]).errors, []);
  const invalid = parseArgs(["radar", "--min-stars", "abc", "--max-stars", "10"]);
  assert.deepEqual(invalid.errors, ["--min-stars must be a non-negative integer"]);
});
