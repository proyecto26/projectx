import path from "node:path";
import * as prompts from "@clack/prompts";
import chalk from "chalk";
import { execa } from "execa";
import fs from "fs-extra";
import ora from "ora";
import { kebabCase } from "../utils/case.js";
import { findProjectRoot } from "../utils/paths.js";

interface InitOptions {
  name?: string;
  skipInstall?: boolean;
  yes?: boolean;
  cleanup?: boolean;
}

export async function initCommand(options: InitOptions = {}): Promise<void> {
  const projectRoot = findProjectRoot();

  if (!projectRoot) {
    console.error(
      chalk.red(
        "\nError: Could not find ProjectX root directory. Make sure you're inside a ProjectX project.",
      ),
    );
    process.exit(1);
  }

  console.log(chalk.cyan("\n🎨 Initialize/Customize ProjectX\n"));
  console.log(
    chalk.gray(
      "This command helps you customize the template for your project.\n",
    ),
  );

  // Get new project name
  let projectName = options.name;
  if (options.yes && !projectName) throw new Error("--yes requires --name");
  if (!projectName) {
    const currentName = await getCurrentProjectName(projectRoot);
    const nameInput = await prompts.text({
      message: "Project name:",
      placeholder: "my-project",
      defaultValue: currentName !== "projectx" ? currentName : "",
      validate: (value) => {
        if (!value || value.trim() === "") return "Project name is required";
        if (!/^[a-z][a-z0-9-]*$/.test(value)) {
          return "Must be lowercase with hyphens (e.g., my-awesome-project)";
        }
        return undefined;
      },
    });

    if (prompts.isCancel(nameInput)) {
      console.log(chalk.yellow("\nOperation cancelled."));
      process.exit(0);
    }

    projectName = kebabCase(nameInput);
  }

  if (!/^[a-z][a-z0-9-]*$/.test(projectName) || projectName === "proyecto26") {
    throw new Error(
      "Use a lowercase workspace name distinct from the published scope",
    );
  }
  // Ask what to customize
  const customizations = options.yes
    ? ["rename", "docker", ...(options.cleanup ? ["cleanup"] : [])]
    : await prompts.multiselect({
        message: "What would you like to customize?",
        options: [
          {
            value: "rename",
            label: "Rename project",
            hint: "Update package names and references",
          },
          {
            value: "cleanup",
            label: "Clean up example services",
            hint: "Delete auth, order, product and the sample staging files",
          },
          {
            value: "docker",
            label: "Update Docker configuration",
            hint: "Update docker-compose.yml",
          },
        ],
        required: false,
      });

  if (prompts.isCancel(customizations)) {
    console.log(chalk.yellow("\nOperation cancelled."));
    process.exit(0);
  }

  if (customizations.length === 0) {
    console.log(chalk.yellow("\nNo customizations selected. Exiting."));
    return;
  }

  // Confirmation
  console.log(chalk.cyan("\n📋 Actions to perform:\n"));
  if (customizations.includes("rename")) {
    console.log(`  • Rename project to: ${chalk.green(projectName)}`);
  }
  if (customizations.includes("cleanup")) {
    console.log(
      "  • Delete example services (auth, order, product) and sample staging files",
    );
  }
  if (customizations.includes("docker")) {
    console.log("  • Update Docker configuration");
  }

  const confirm =
    options.yes ||
    (await prompts.confirm({
      message: "Proceed with these changes?",
    }));

  if (prompts.isCancel(confirm) || !confirm) {
    console.log(chalk.yellow("\nOperation cancelled."));
    process.exit(0);
  }

  // Perform customizations
  const spinner = ora("Customizing project...").start();

  try {
    if (customizations.includes("rename")) {
      spinner.text = "Renaming project...";
      await renameProject(projectRoot, projectName);
    }

    if (customizations.includes("cleanup")) {
      spinner.text = "Removing example services...";
      await cleanupExampleServices(projectRoot);
    }

    if (customizations.includes("docker")) {
      spinner.text = "Updating Docker configuration...";
      await updateDockerConfig(projectRoot, projectName);
    }

    spinner.succeed("Project customized successfully!");

    // Run pnpm install unless skipped
    if (!options.skipInstall) {
      const installSpinner = ora("Installing dependencies...").start();
      try {
        await execa("pnpm", ["install"], { cwd: projectRoot, stdio: "pipe" });
        installSpinner.succeed("Dependencies installed!");
      } catch {
        installSpinner.warn(
          "Could not install dependencies. Run 'pnpm install' manually.",
        );
      }
    }

    console.log(chalk.cyan("\n✅ Project customization complete!\n"));
    console.log(chalk.white("Next steps:\n"));
    console.log(chalk.gray("  1. Review the changes in your code"));
    console.log(chalk.gray("  2. Update .env file as needed"));
    console.log(chalk.gray(`  3. Run: ${chalk.yellow("pnpm dev")}`));
  } catch (error) {
    spinner.fail("Failed to customize project");
    console.error(chalk.red("\nError:"), error);
    process.exit(1);
  }
}

async function getCurrentProjectName(projectRoot: string): Promise<string> {
  const packageJsonPath = path.join(projectRoot, "package.json");
  const pkg = await fs.readJson(packageJsonPath);
  return pkg.name || "projectx";
}

async function renameProject(
  projectRoot: string,
  newName: string,
): Promise<void> {
  const oldName = await getCurrentProjectName(projectRoot);
  if (oldName === newName) return;
  const scope = `@${oldName}/`;
  const replacement = `@${newName}/`;
  const roots = new Set([
    "apps",
    "packages",
    "turbo",
    "deployment",
    "docs",
    ".github",
    ".vscode",
    ".agents",
    ".cursor",
    ".claude",
  ]);
  const skip = new Set([
    "node_modules",
    "dist",
    "build",
    "coverage",
    "generated",
    "worktrees",
    ".turbo",
    ".git",
    ".react-router",
    "playwright-report",
    "test-results",
    ".cache",
  ]);
  const changedSources: string[] = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const name = entry.name;
      const file = path.join(dir, name);
      if (entry.isDirectory()) {
        if (!skip.has(name) && (dir !== projectRoot || roots.has(name)))
          await visit(file);
      } else if (
        entry.isFile() &&
        (!name.startsWith(".env") || name === ".env.example") &&
        (/\.(?:[cm]?[jt]sx?|jsonc?|css|ya?ml|hbs|mdc?|sh|Dockerfile)$/.test(
          name,
        ) ||
          name === "Dockerfile" ||
          name === ".env.example")
      ) {
        const changed = await updateText(file, (text) =>
          text.replaceAll(scope, replacement),
        );
        if (changed && /\.[cm]?[jt]sx?$/.test(name))
          changedSources.push(path.relative(projectRoot, file));
      }
    }
  }
  await visit(projectRoot);
  // A new scope can change import order and line wrapping.
  if (changedSources.length) {
    await execa(
      "pnpm",
      [
        "exec",
        "biome",
        "check",
        "--write",
        "--no-errors-on-unmatched",
        ...changedSources,
      ],
      { cwd: projectRoot },
    );
  }
  const manifest = path.join(projectRoot, "package.json");
  const pkg = await fs.readJson(manifest);
  pkg.name = newName;
  await fs.writeJson(manifest, pkg, { spaces: 2 });
}

async function updateText(file: string, change: (input: string) => string) {
  if (!(await fs.pathExists(file)) || !(await fs.lstat(file)).isFile()) return;
  const before = await fs.readFile(file, "utf8");
  const after = change(before);
  if (before === after) return false;
  await fs.writeFile(file, after);
  return true;
}

async function cleanupExampleServices(projectRoot: string): Promise<void> {
  const services = ["auth", "order", "product"];
  const file = (name: string) => path.join(projectRoot, name);
  const pkg = await fs.readJson(file("package.json"));
  for (const service of services) {
    for (const command of ["dev", "build", "mcp"])
      delete pkg.scripts[`${command}:${service}`];
    await fs.remove(file(`apps/${service}`));
  }
  const filters = / --filter=(?:auth|order|product)(?:\^\.\.\.)?(?=\s|$)/g;
  pkg.scripts.dev = pkg.scripts.dev.replace(filters, "");
  await fs.writeJson(file("package.json"), pkg, { spaces: 2 });
  await updateText(file("docker-compose.yml"), (text) =>
    text
      .replace(/^ {2}# Public tunnel to the order service.*\n/m, "")
      .replace(
        /^ {2}(?:auth|order|product|ngrok-order):\n(?:^(?: {4}.*)?\n)*/gm,
        "",
      )
      .replace(/^ +- \/app\/apps\/(?:auth|order|product)\/node_modules\n/gm, "")
      .replace(filters, ""),
  );
  await updateText(file("pnpm-lock.yaml"), (text) =>
    text.replace(
      /^ {2}apps\/(?:auth|order|product):\n(?:^(?: {4}.*)?\n)*/gm,
      "",
    ),
  );
  await updateText(file(".github/workflows/ci.yml"), (text) =>
    text.replace(
      /^ {6}- name: Verify production shutdown on SIGTERM\n(?:^ {8}.*\n)*/gm,
      "",
    ),
  );
  await updateText(file(".vscode/launch.json"), (text) =>
    text.replace(
      /,\n {4}\{\n {6}"name": "Debug (?:Auth|Order|Product) Service",\n(?:^ {6}.*\n)* {4}\}/gm,
      "",
    ),
  );
  // Only remove shipped examples. Preserve any other deployment files.
  for (const example of [
    "compose.auth-staging.yml",
    "compose.mobile-staging.yml",
    ...[
      "MOBILE.md",
      "README.md",
      "auth.Dockerfile",
      "auth.Dockerfile.dockerignore",
      "gateway.Dockerfile",
      "mobile.Dockerfile",
      "mobile.Dockerfile.dockerignore",
      "mobile.conf",
      "storage-setup.Dockerfile",
    ].map((name) => `deployment/staging/${name}`),
  ])
    await fs.remove(file(example));
}

async function updateDockerConfig(
  projectRoot: string,
  projectName: string,
): Promise<void> {
  await updateText(path.join(projectRoot, "docker-compose.yml"), (text) =>
    text.replace(
      /COMPOSE_PROJECT_NAME:-[a-z0-9-]+/g,
      `COMPOSE_PROJECT_NAME:-${projectName}`,
    ),
  );
  await updateText(path.join(projectRoot, ".env.example"), (text) =>
    text.replace(
      /^COMPOSE_PROJECT_NAME=.*$/m,
      `COMPOSE_PROJECT_NAME=${projectName}`,
    ),
  );
}
