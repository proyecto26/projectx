import { execSync } from "node:child_process";
import { join } from "node:path";

// These packages have their own npm lockfiles outside the pnpm workspace.
for (const project of ["server", "ui"]) {
  const options = { cwd: join(import.meta.dirname, project), stdio: "inherit" };
  execSync(
    "npm ci --include=dev --ignore-scripts --no-audit --no-fund",
    options,
  );
  execSync("npm run build", options);
}
