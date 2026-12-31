// Cross-platform runner for all unit test files under tests/.
// Avoids shell glob differences between Windows cmd/PowerShell and Linux CI.
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { availableParallelism } from "node:os";

const testsDir = join(import.meta.dirname, "..", "tests");
const files = readdirSync(testsDir)
  .filter((name) => name.endsWith(".test.js"))
  .sort()
  .map((name) => join("tests", name));

if (files.length === 0) {
  console.error("No *.test.js files found in tests/");
  process.exit(1);
}

// Each test file is its own Node process: capping how many run at once keeps the machine usable.
// Override with TEST_CONCURRENCY=1 (quietest) or any higher number (faster on a big machine).
const concurrency = Number(process.env.TEST_CONCURRENCY) || Math.max(1, Math.min(2, availableParallelism() - 1));

const result = spawnSync(process.execPath, ["--test", `--test-concurrency=${concurrency}`, ...files], {
  stdio: "inherit",
});

process.exit(result.status ?? 1);
