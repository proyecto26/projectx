import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { PlopTypes } from "@turbo/gen";

// Helper to find next available port
function getNextAvailablePort(basePath: string): number {
  const appsDir = path.join(basePath, "apps");
  const existingPorts = [8086]; // The search and embedding services use 8084–8086.

  if (fs.existsSync(appsDir)) {
    const apps = fs.readdirSync(appsDir, { withFileTypes: true });
    for (const app of apps) {
      if (app.isDirectory()) {
        const envConfigPath = path.join(
          appsDir,
          app.name,
          "src/config/env.config.ts",
        );
        if (fs.existsSync(envConfigPath)) {
          const content = fs.readFileSync(envConfigPath, "utf-8");
          const portMatch = content.match(/(\w+)_PORT/);
          if (portMatch) {
            // Try to find the default port in app.config.ts
            const appConfigPath = path.join(
              appsDir,
              app.name,
              "src/config/app.config.ts",
            );
            if (fs.existsSync(appConfigPath)) {
              const appContent = fs.readFileSync(appConfigPath, "utf-8");
              const defaultPort = appContent.match(/\|\|\s*(\d+)/);
              if (defaultPort?.[1]) {
                existingPorts.push(Number.parseInt(defaultPort[1], 10));
              }
            }
          }
        }
      }
    }
  }

  const maxPort = Math.max(...existingPorts);
  return maxPort + 1;
}

// A cleanup can reduce the number of apps without freeing Search's debug port.
function getNextDebugPort(root: string) {
  const compose = fs.readFileSync(
    path.join(root, "docker-compose.yml"),
    "utf8",
  );
  const ports = Array.from(compose.matchAll(/:(9\d{3})"/g), ([, port]) =>
    Number(port),
  );
  return Math.max(9233, ...ports) + 1;
}

function formatGenerated(root: string, ...files: string[]) {
  execFileSync(
    process.execPath,
    [
      path.join(root, "node_modules/@biomejs/biome/bin/biome"),
      "check",
      "--write",
      ...files,
    ],
    { cwd: root, stdio: "inherit" },
  );
  return "Checked the generated files with Biome";
}

function serviceSetup(
  root: string,
  debugPort: number,
  temporal: boolean,
): PlopTypes.ActionType[] {
  return [
    {
      type: "modify",
      path: "package.json",
      transform: (content: string, ans: Record<string, unknown>) => {
        const pkg = JSON.parse(content);
        const service = ans.serviceName as string;
        for (const script of ["build", "dev"])
          pkg.scripts[`${script}:${service}`] =
            `turbo run ${script} --filter=${service}`;
        pkg.scripts = Object.fromEntries(
          Object.entries(pkg.scripts).sort(([a], [b]) => a.localeCompare(b)),
        );
        return `${JSON.stringify(pkg, null, 2)}\n`;
      },
    } as PlopTypes.ActionType,
    {
      type: "modify",
      path: "docker-compose.yml",
      transform: (content: string, ans: Record<string, unknown>) => {
        const service = ans.serviceName as string;
        const port = `${service.toUpperCase().replace(/-/g, "_")}_PORT`;
        const mapping = `\${${port}:-${ans.port}}`;
        const block = `
  ${service}:
    <<: *service-common
    init: true
    depends_on:
      builder:
        condition: service_completed_successfully${temporal ? "\n      temporal:\n        condition: service_healthy" : ""}
    command:
      - /bin/sh
      - -c
      - |
        cd /app/apps/${service} && \\
        exec pnpm start:debug
    ports:
      - "${mapping}:${mapping}"
      - "${debugPort}:${debugPort}"
`;
        const build = /^( +pnpm turbo run build [^&\n]+?)( +&&)/m;
        const modules = /^( +)# Packages node_modules/gm;
        if (
          !build.test(content) ||
          !content.includes("# Packages node_modules") ||
          !content.includes("\nnetworks:")
        )
          throw new Error(
            "Cannot locate the Compose builder, module volumes or services",
          );
        return content
          .replace(build, `$1 --filter=${service}^...$2`)
          .replace(
            modules,
            `$1- /app/apps/${service}/node_modules\n$1# Packages node_modules`,
          )
          .replace("\nnetworks:", `${block}\nnetworks:`);
      },
    } as PlopTypes.ActionType,
    (answers) => formatGenerated(root, `apps/${answers?.serviceName}`),
  ];
}

export default function generator(plop: PlopTypes.NodePlopAPI): void {
  // Get the root path
  const rootPath = plop.getDestBasePath();

  plop.setHelper("json", (value: string) => JSON.stringify(value));
  // Custom helpers
  plop.setHelper("upperSnakeCase", (text: string) => {
    return text
      .replace(/([a-z])([A-Z])/g, "$1_$2")
      .replace(/[-\s]+/g, "_")
      .toUpperCase();
  });

  // ============================================
  // PHASE 1: Basic NestJS Service Generator
  // ============================================
  plop.setGenerator("nestjs-service", {
    description:
      "Create a new NestJS microservice (without Temporal workflows)",
    prompts: [
      {
        type: "input",
        name: "serviceName",
        message: "What is the name of the service?",
        validate: (input: string) => {
          if (!input || input.trim() === "") {
            return "Service name is required";
          }
          if (!/^[a-z][a-z0-9-]*$/.test(input)) {
            return "Service name must be lowercase, start with a letter, and contain only letters, numbers, and hyphens";
          }
          const serviceDir = path.join(rootPath, "apps", input);
          if (fs.existsSync(serviceDir)) {
            return `Service "${input}" already exists`;
          }
          return true;
        },
      },
      {
        type: "input",
        name: "port",
        message: "What port should the service run on?",
        default: () => getNextAvailablePort(rootPath).toString(),
        validate: (input: string) => {
          const port = /^\d+$/.test(input) ? Number(input) : Number.NaN;
          if (Number.isNaN(port) || port < 1 || port > 65535) {
            return "Port must be a valid number between 1 and 65535";
          }
          return true;
        },
      },
      {
        type: "input",
        name: "description",
        message: "Brief description of the service:",
        default: (answers: { serviceName: string }) =>
          `${answers.serviceName.charAt(0).toUpperCase() + answers.serviceName.slice(1)} microservice`,
      },
      {
        type: "confirm",
        name: "includeEmail",
        message: "Include Email module (@projectx/email)?",
        default: false,
      },
      {
        type: "confirm",
        name: "includePayment",
        message: "Include Payment module (@projectx/payment)?",
        default: false,
      },
    ],
    actions: (answers) => {
      if (!answers) return [];

      const debugPort = getNextDebugPort(rootPath);
      const data = {
        ...answers,
        debugPort,
      };

      const actions: PlopTypes.ActionType[] = [
        // Package files
        {
          type: "add",
          path: "apps/{{serviceName}}/package.json",
          templateFile: "templates/nestjs-service/package.json.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/tsconfig.json",
          templateFile: "templates/nestjs-service/tsconfig.json.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/nest-cli.json",
          templateFile: "templates/nestjs-service/nest-cli.json.hbs",
          data,
        },
        // Source files
        {
          type: "add",
          path: "apps/{{serviceName}}/src/main.ts",
          templateFile: "templates/nestjs-service/src/main.ts.hbs",
          data,
        },
        // App files
        {
          type: "add",
          path: "apps/{{serviceName}}/src/app/app.module.ts",
          templateFile: "templates/nestjs-service/src/app/app.module.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/app/app.controller.ts",
          templateFile:
            "templates/nestjs-service/src/app/app.controller.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/app/app.service.ts",
          templateFile: "templates/nestjs-service/src/app/app.service.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/app/app.controller.spec.ts",
          templateFile:
            "templates/nestjs-service/src/app/app.controller.spec.ts.hbs",
          data,
        },
        // Config files
        {
          type: "add",
          path: "apps/{{serviceName}}/src/config/app.config.ts",
          templateFile: "templates/nestjs-service/src/config/app.config.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/config/env.config.ts",
          templateFile: "templates/nestjs-service/src/config/env.config.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/config/swagger.config.ts",
          templateFile:
            "templates/nestjs-service/src/config/swagger.config.ts.hbs",
          data,
        },
        // Test files
        {
          type: "add",
          path: "apps/{{serviceName}}/test/jest-e2e.json",
          templateFile: "templates/nestjs-service/test/jest-e2e.json.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/test/app.e2e-spec.ts",
          templateFile: "templates/nestjs-service/test/app.e2e-spec.ts.hbs",
          data,
        },
      ];

      actions.push(...serviceSetup(rootPath, debugPort, false));

      // Final message
      actions.push({
        type: "add",
        path: "apps/{{serviceName}}/.generated",
        template: `Service generated successfully!

Next steps:
1. Add {{upperSnakeCase serviceName}}_PORT={{port}} to your .env file
2. Run: pnpm install
3. Run: pnpm dev:{{serviceName}}

Your service will be available at: http://localhost:{{port}}/{{serviceName}}
Swagger docs: http://localhost:{{port}}/{{serviceName}}/docs
`,
        data,
      });

      return actions;
    },
  });

  // ============================================
  // PHASE 2: Temporal-enabled NestJS Service Generator
  // ============================================
  plop.setGenerator("nestjs-temporal-service", {
    description:
      "Create a new NestJS microservice with Temporal workflow support",
    prompts: [
      {
        type: "input",
        name: "serviceName",
        message: "What is the name of the service?",
        validate: (input: string) => {
          if (!input || input.trim() === "") {
            return "Service name is required";
          }
          if (!/^[a-z][a-z0-9-]*$/.test(input)) {
            return "Service name must be lowercase, start with a letter, and contain only letters, numbers, and hyphens";
          }
          const serviceDir = path.join(rootPath, "apps", input);
          if (fs.existsSync(serviceDir)) {
            return `Service "${input}" already exists`;
          }
          return true;
        },
      },
      {
        type: "input",
        name: "port",
        message: "What port should the service run on?",
        default: () => getNextAvailablePort(rootPath).toString(),
        validate: (input: string) => {
          const port = /^\d+$/.test(input) ? Number(input) : Number.NaN;
          if (Number.isNaN(port) || port < 1 || port > 65535) {
            return "Port must be a valid number between 1 and 65535";
          }
          return true;
        },
      },
      {
        type: "input",
        name: "description",
        message: "Brief description of the service:",
        default: (answers: { serviceName: string }) =>
          `${answers.serviceName.charAt(0).toUpperCase() + answers.serviceName.slice(1)} microservice with Temporal workflows`,
      },
      {
        type: "input",
        name: "workflowName",
        message: "Name of the initial workflow (e.g., 'process', 'handle'):",
        default: "process",
        validate: (input: string) => {
          if (!input || input.trim() === "") {
            return "Workflow name is required";
          }
          if (!/^[a-z][a-zA-Z0-9]*$/.test(input)) {
            return "Workflow name must be camelCase";
          }
          return true;
        },
      },
      {
        type: "confirm",
        name: "includeEmail",
        message: "Include Email module (@projectx/email)?",
        default: true,
      },
      {
        type: "confirm",
        name: "includePayment",
        message: "Include Payment module (@projectx/payment)?",
        default: false,
      },
    ],
    actions: (answers) => {
      if (!answers) return [];

      const debugPort = getNextDebugPort(rootPath);
      const data = {
        ...answers,
        debugPort,
        hasTemporal: true,
      };

      const actions: PlopTypes.ActionType[] = [
        // Package files
        {
          type: "add",
          path: "apps/{{serviceName}}/package.json",
          templateFile: "templates/nestjs-temporal-service/package.json.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/tsconfig.json",
          templateFile: "templates/nestjs-temporal-service/tsconfig.json.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/nest-cli.json",
          templateFile: "templates/nestjs-temporal-service/nest-cli.json.hbs",
          data,
        },
        // Source files
        {
          type: "add",
          path: "apps/{{serviceName}}/src/main.ts",
          templateFile: "templates/nestjs-temporal-service/src/main.ts.hbs",
          data,
        },
        // App files
        {
          type: "add",
          path: "apps/{{serviceName}}/src/app/app.module.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/app/app.module.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/app/app.controller.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/app/app.controller.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/app/app.service.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/app/app.service.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/app/app.controller.spec.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/app/app.controller.spec.ts.hbs",
          data,
        },
        // Activities
        {
          type: "add",
          path: "apps/{{serviceName}}/src/app/activities/activities.module.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/app/activities/activities.module.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/app/activities/activities.service.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/app/activities/activities.service.ts.hbs",
          data,
        },
        // Workflows
        {
          type: "add",
          path: "apps/{{serviceName}}/src/workflows/index.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/workflows/index.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/workflows/{{workflowName}}.workflow.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/workflows/workflow.ts.hbs",
          data,
        },
        // Config files
        {
          type: "add",
          path: "apps/{{serviceName}}/src/config/app.config.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/config/app.config.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/config/env.config.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/config/env.config.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/config/swagger.config.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/config/swagger.config.ts.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/src/config/temporal.config.ts",
          templateFile:
            "templates/nestjs-temporal-service/src/config/temporal.config.ts.hbs",
          data,
        },
        // Test files
        {
          type: "add",
          path: "apps/{{serviceName}}/test/jest-e2e.json",
          templateFile:
            "templates/nestjs-temporal-service/test/jest-e2e.json.hbs",
          data,
        },
        {
          type: "add",
          path: "apps/{{serviceName}}/test/app.e2e-spec.ts",
          templateFile:
            "templates/nestjs-temporal-service/test/app.e2e-spec.ts.hbs",
          data,
        },
      ];

      actions.push(...serviceSetup(rootPath, debugPort, true));

      // Final message
      actions.push({
        type: "add",
        path: "apps/{{serviceName}}/.generated",
        template: `Temporal-enabled service generated successfully!

Next steps:
1. Add {{upperSnakeCase serviceName}}_PORT={{port}} to your .env file
2. Run: pnpm install
3. Run: pnpm dev:{{serviceName}}

Your service will be available at: http://localhost:{{port}}/{{serviceName}}
Swagger docs: http://localhost:{{port}}/{{serviceName}}/docs
Temporal UI: http://localhost:8080 (to monitor workflows)

Task Queue: {{serviceName}}
Initial Workflow: {{workflowName}}{{pascalCase serviceName}}Workflow
`,
        data,
      });

      return actions;
    },
  });

  // ============================================
  // Workflow Generator (add to existing service)
  // ============================================
  plop.setGenerator("workflow", {
    description: "Add a new Temporal workflow to an existing service",
    prompts: [
      {
        type: "list",
        name: "serviceName",
        message: "Which service should the workflow be added to?",
        choices: (() => {
          const appsDir = path.join(rootPath, "apps");
          if (!fs.existsSync(appsDir)) return [];

          return fs
            .readdirSync(appsDir, { withFileTypes: true })
            .filter((dirent) => {
              if (!dirent.isDirectory()) return false;
              // Check if it has Temporal config
              const temporalConfig = path.join(
                appsDir,
                dirent.name,
                "src/config/temporal.config.ts",
              );
              return fs.existsSync(temporalConfig);
            })
            .map((dirent) => ({ name: dirent.name, value: dirent.name }));
        })(),
      },
      {
        type: "input",
        name: "workflowName",
        message:
          "What is the name of the workflow (e.g., 'checkout', 'refund')?",
        validate: (input: string) => {
          if (!input || input.trim() === "") {
            return "Workflow name is required";
          }
          if (!/^[a-z][a-zA-Z0-9]*$/.test(input)) {
            return "Workflow name must be camelCase";
          }
          return true;
        },
      },
      {
        type: "input",
        name: "workflowDescription",
        message: "Brief description of the workflow:",
        default: (answers: { workflowName: string }) =>
          `Handles ${answers.workflowName} process`,
      },
    ],
    actions: [
      {
        type: "add",
        path: "apps/{{serviceName}}/src/workflows/{{workflowName}}.workflow.ts",
        templateFile: "templates/workflow/workflow.ts.hbs",
      },
      {
        type: "modify",
        path: "apps/{{serviceName}}/src/workflows/index.ts",
        transform: (content: string, ans: Record<string, unknown>) => {
          const wfName = ans.workflowName as string;
          const exportLine = `export * from "./${wfName}.workflow";`;
          if (content.includes(exportLine)) return content;
          return `${content.trim()}\n${exportLine}\n`;
        },
      },
      (answers) => {
        const folder = `apps/${answers?.serviceName}/src/workflows`;
        return formatGenerated(
          rootPath,
          `${folder}/${answers?.workflowName}.workflow.ts`,
          `${folder}/index.ts`,
        );
      },
    ],
  });
}
