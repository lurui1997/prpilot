import test from "node:test";
import assert from "node:assert/strict";
import { parseRepo } from "../src/util.mjs";

test("repository URLs accept clone suffix followed by trailing slashes", () => {
  for (const input of ["owner/repo", "owner/repo/", "https://github.com/owner/repo.git", "https://github.com/owner/repo.git/", "https://github.com/owner/repo.git///"]) {
    assert.deepEqual(parseRepo(input), { owner: "owner", repo: "repo", full: "owner/repo" });
  }
  assert.equal(parseRepo("owner/.github").repo, ".github");
  for (const input of ["owner/.", "owner/..", "https://github.com/owner/../"]) {
    assert.throws(() => parseRepo(input), /Invalid repository/);
  }
});
