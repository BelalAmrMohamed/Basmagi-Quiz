// Cross-platform runner for all unit test files under tests/.
// Avoids shell glob differences between Windows cmd/PowerShell and Linux CI.
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const testsDir = join(import.meta.dirname, "..", "tests");
const files = readdirSync(testsDir)
  .filter((name) => name.endsWith(".test.js"))
  .sort()
  .map((name) => join("tests", name));

if (files.length === 0) {
  console.error("No *.test.js files found in tests/");
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--test", ...files], {
  stdio: "inherit",
});

process.exit(result.status ?? 1);
