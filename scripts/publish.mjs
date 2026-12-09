// Publishes prebuilt package tarballs in dependency order, skipping versions already on npm.
// Usage: node scripts/publish.mjs <tarball dir>
// Each tarball's version must match the release tag (GITHUB_REF_NAME) when that is set.
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const order = ["@automiq/client", "@automiq/mcp", "@automiq/cli"];
const dir = process.argv[2];
if (!dir) {
  console.error("Usage: node scripts/publish.mjs <tarball dir>");
  process.exit(1);
}

// Read name and version from inside each tarball, not from the checkout.
const tarballs = new Map();
for (const file of readdirSync(dir).filter((f) => f.endsWith(".tgz"))) {
  const path = resolve(dir, file);
  const read = spawnSync("tar", ["-xzOf", path, "package/package.json"], { encoding: "utf8" });
  if (read.status !== 0) {
    console.error(`Cannot read package.json from ${file}:\n${read.stderr}`);
    process.exit(1);
  }
  const { name, version } = JSON.parse(read.stdout);
  if (tarballs.has(name)) {
    console.error(`More than one tarball for ${name}`);
    process.exit(1);
  }
  tarballs.set(name, { path, version });
}

const extra = [...tarballs.keys()].filter((name) => !order.includes(name));
const missing = order.filter((name) => !tarballs.has(name));
if (extra.length || missing.length) {
  console.error(`Unexpected tarballs: ${extra.join(", ") || "none"}. Missing: ${missing.join(", ") || "none"}`);
  process.exit(1);
}

const tag = process.env.GITHUB_REF_NAME;
if (tag) {
  for (const [name, { version }] of tarballs) {
    if (tag !== `v${version}`) {
      console.error(`Tag ${tag} does not match ${name} tarball version ${version}`);
      process.exit(1);
    }
  }
}

for (const name of order) {
  const { path, version } = tarballs.get(name);
  const view = spawnSync("npm", ["view", `${name}@${version}`, "version"], { encoding: "utf8" });
  if (view.status === 0 && view.stdout.trim() === version) {
    console.log(`${name}@${version} already published, skipping`);
    continue;
  }
  if (view.status !== 0 && !/E404/.test(view.stderr)) {
    console.error(view.stderr);
    process.exit(1);
  }
  console.log(`Publishing ${name}@${version}`);
  const pub = spawnSync("npm", ["publish", path, "--access", "public", "--provenance"], { stdio: "inherit" });
  if (pub.status !== 0) process.exit(pub.status ?? 1);
}
