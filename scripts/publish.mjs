// Publishes each package unless that exact version is already on npm.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const dirs = ["packages/client", "packages/mcp", "packages/cli"];

for (const dir of dirs) {
  const { name, version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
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
  const pub = spawnSync("npm", ["publish", "-w", name, "--access", "public", "--provenance"], { stdio: "inherit" });
  if (pub.status !== 0) process.exit(pub.status ?? 1);
}
