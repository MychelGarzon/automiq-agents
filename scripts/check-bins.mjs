// Fails if a package's bin entries would be dropped by npm or point to a missing file.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const dirs = ["packages/client", "packages/mcp", "packages/cli"];
let failed = false;

for (const dir of dirs) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const bin = typeof pkg.bin === "string" ? { [pkg.name]: pkg.bin } : (pkg.bin ?? {});
  for (const [name, path] of Object.entries(bin)) {
    if (path.startsWith("./") || path.startsWith("/")) {
      console.error(`${pkg.name}: bin "${name}" must not start with "./" or "/" (got ${path})`);
      failed = true;
    } else if (!existsSync(join(dir, path))) {
      console.error(`${pkg.name}: bin "${name}" points to missing file ${path}. Run the build first.`);
      failed = true;
    }
  }
}

if (failed) process.exit(1);
console.log("bin check ok");
