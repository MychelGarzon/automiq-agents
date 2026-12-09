// Fails unless the release tag matches every package version and the tagged commit is on origin/main.
// Usage: node scripts/verify-release.mjs (reads GITHUB_REF_NAME and GITHUB_SHA)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const dirs = ["packages/client", "packages/mcp", "packages/cli"];
const tag = process.env.GITHUB_REF_NAME;
const sha = process.env.GITHUB_SHA;
let failed = false;

if (!tag || !sha) {
  console.error("GITHUB_REF_NAME and GITHUB_SHA must be set");
  process.exit(1);
}

for (const dir of dirs) {
  const { name, version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  if (tag !== `v${version}`) {
    console.error(`Tag ${tag} does not match ${name} version ${version} (expected v${version})`);
    failed = true;
  }
}

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });

const fetch = git("fetch", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main");
if (fetch.status !== 0) {
  console.error(`git fetch origin main failed:\n${fetch.stderr}`);
  process.exit(1);
}

const ancestor = git("merge-base", "--is-ancestor", sha, "refs/remotes/origin/main");
if (ancestor.status === 1) {
  console.error(`Tagged commit ${sha} is not reachable from origin/main`);
  failed = true;
} else if (ancestor.status !== 0) {
  console.error(`git merge-base failed:\n${ancestor.stderr}`);
  failed = true;
}

if (failed) process.exit(1);
console.log(`Release ${tag} verified: versions match and ${sha} is on origin/main`);
