import * as prompts from "@clack/prompts";
import chalk from "chalk";
import { execa } from "execa";
import ora from "ora";
import { kebabCase } from "../utils/case.js";
import {
  findProjectRoot,
  getNextAvailablePort,
  getTemporalServices,
  serviceExists,
} from "../utils/paths.js";

interface GenerateOptions {
  name?: string;
  port?: string;
  withEmail?: boolean;
  withPayment?: boolean;
  service?: string;
  description?: string;
  workflow?: string;
  yes?: boolean;
}

export async function generateCommand(
  inputType?: string,
  options: GenerateOptions = {},
): Promise<void> {
  const projectRoot = findProjectRoot();

  if (!projectRoot) {
    console.error(
      chalk.red(
        "\nError: Could not find ProjectX root directory. Make sure you're inside a ProjectX project.",
      ),
    );
    process.exit(1);
  }

  if (
    options.yes &&
    (!inputType ||
      !options.name ||
      (inputType === "workflow" && !options.service))
  ) {
    console.error(
      "--yes requires a generator type and --name. For workflow also supply --service.",
    );
    process.exit(1);
  }
  // If type not provided, ask for it
  let generatorType = inputType;
  if (!generatorType) {
    const selectedType = await prompts.select({
      message: "What would you like to generate?",
      options: [
        {
          value: "service",
          label: "Basic NestJS service",
          hint: "Without Temporal workflows",
        },
        {
          value: "temporal-service",
          label: "Temporal-enabled service",
          hint: "With workflows and activities",
        },
        {
          value: "workflow",
          label: "Workflow",
          hint: "Add to existing service",
        },
      ],
    });

    if (prompts.isCancel(selectedType)) {
      console.log(chalk.yellow("\nOperation cancelled."));
      process.exit(0);
    }

    generatorType = selectedType;
  }

  if (
    options.name &&
    !(
      generatorType === "workflow" ? /^[a-z][a-zA-Z0-9]*$/ : /^[a-z][a-z0-9-]*$/
    ).test(options.name)
  ) {
    console.error("Use a lowercase service name or a camelCase workflow name.");
    process.exit(1);
  }
  if (
    options.workflow !== undefined &&
    !/^[a-z][a-zA-Z0-9]*$/.test(options.workflow)
  ) {
    console.error("The initial workflow name must be camelCase.");
    process.exit(1);
  }

  switch (generatorType) {
    case "service":
      await generateService(projectRoot, options, false);
      break;
    case "temporal-service":
      await generateService(projectRoot, options, true);
      break;
    case "workflow":
      await generateWorkflow(projectRoot, options);
      break;
    default:
      console.error(chalk.red(`\nUnknown generator type: ${generatorType}`));
      console.log(
        chalk.gray("Available types: service, temporal-service, workflow"),
      );
      process.exit(1);
  }
}

async function runGenerator(
  root: string,
  generator: string,
  answers: string[],
) {
  await execa("turbo", ["gen", generator, "--args", ...answers], {
    cwd: root,
    stdin: "ignore",
    preferLocal: true,
  });
}

async function generateService(
  projectRoot: string,
  options: GenerateOptions,
  withTemporal: boolean,
): Promise<void> {
  console.log(
    chalk.cyan(
      `\n${withTemporal ? "🔄" : "🏗️"} Creating ${withTemporal ? "Temporal-enabled" : "basic"} NestJS service...\n`,
    ),
  );

  // Get service name
  let serviceName = options.name;
  if (!serviceName) {
    const nameInput = await prompts.text({
      message: "Service name (lowercase, e.g., inventory):",
      placeholder: "my-service",
      validate: (value) => {
        if (!value || value.trim() === "") return "Service name is required";
        if (!/^[a-z][a-z0-9-]*$/.test(value)) {
          return "Must be lowercase, start with a letter, contain only letters, numbers, and hyphens";
        }
        if (serviceExists(projectRoot, value)) {
          return `Service "${value}" already exists`;
        }
        return undefined;
      },
    });

    if (prompts.isCancel(nameInput)) {
      console.log(chalk.yellow("\nOperation cancelled."));
      process.exit(0);
    }

    serviceName = kebabCase(nameInput);
  }

  if (serviceExists(projectRoot, serviceName)) {
    console.error(`Service "${serviceName}" already exists`);
    process.exit(1);
  }
  if (
    options.port !== undefined &&
    (!/^\d+$/.test(options.port) ||
      Number(options.port) < 1 ||
      Number(options.port) > 65535)
  ) {
    console.error("Port must be an integer from 1 to 65535.");
    process.exit(1);
  }
  let port =
    options.port ??
    (options.yes ? String(getNextAvailablePort(projectRoot)) : undefined);
  if (!port) {
    const suggestedPort = getNextAvailablePort(projectRoot);
    const portInput = await prompts.text({
      message: "Port number:",
      placeholder: suggestedPort.toString(),
      defaultValue: suggestedPort.toString(),
      validate: (value) => {
        if (!value) return undefined;
        const p = /^\d+$/.test(value) ? Number(value) : Number.NaN;
        if (Number.isNaN(p) || p < 1 || p > 65535) {
          return "Port must be a valid number between 1 and 65535";
        }
        return undefined;
      },
    });

    if (prompts.isCancel(portInput)) {
      console.log(chalk.yellow("\nOperation cancelled."));
      process.exit(0);
    }

    port = portInput || String(suggestedPort);
  }

  // Get description
  const description = `${serviceName.charAt(0).toUpperCase() + serviceName.slice(1)} microservice${withTemporal ? " with Temporal workflows" : ""}`;
  const descriptionInput =
    options.description ??
    (options.yes
      ? description
      : await prompts.text({
          message: "Service description:",
          placeholder: description,
          defaultValue: description,
        }));

  if (prompts.isCancel(descriptionInput)) {
    console.log(chalk.yellow("\nOperation cancelled."));
    process.exit(0);
  }

  // Optional modules
  let includeEmail = options.withEmail;
  let includePayment = options.withPayment;

  if (
    !options.yes &&
    (includeEmail === undefined || includePayment === undefined)
  ) {
    const modules = await prompts.multiselect({
      message: "Include optional modules:",
      options: [
        {
          value: "email",
          label: "Email (@projectx/email)",
          hint: "Resend integration",
        },
        {
          value: "payment",
          label: "Payment (@projectx/payment)",
          hint: "Stripe integration",
        },
      ],
      required: false,
      initialValues: [
        ...(includeEmail ? ["email"] : []),
        ...(includePayment ? ["payment"] : []),
      ],
    });

    if (prompts.isCancel(modules)) {
      console.log(chalk.yellow("\nOperation cancelled."));
      process.exit(0);
    }

    includeEmail = modules.includes("email");
    includePayment = modules.includes("payment");
  }

  // For Temporal services, get workflow name
  let workflowName = options.workflow ?? "process";
  if (withTemporal && !options.workflow && !options.yes) {
    const workflowInput = await prompts.text({
      message: "Initial workflow name (camelCase):",
      placeholder: "process",
      defaultValue: "process",
      validate: (value) => {
        if (!value) return undefined;
        if (!/^[a-z][a-zA-Z0-9]*$/.test(value)) {
          return "Must be camelCase (e.g., processOrder, handlePayment)";
        }
        return undefined;
      },
    });

    if (prompts.isCancel(workflowInput)) {
      console.log(chalk.yellow("\nOperation cancelled."));
      process.exit(0);
    }

    workflowName = workflowInput || "process";
  }

  // Confirmation
  console.log(chalk.cyan("\n📋 Configuration Summary:\n"));
  console.log(`  Service Name:  ${chalk.green(serviceName)}`);
  console.log(`  Port:          ${chalk.green(port)}`);
  console.log(`  Temporal:      ${chalk.green(withTemporal ? "Yes" : "No")}`);
  if (withTemporal) {
    console.log(`  Workflow:      ${chalk.green(workflowName)}`);
  }
  console.log(`  Email Module:  ${chalk.green(includeEmail ? "Yes" : "No")}`);
  console.log(
    `  Payment Module: ${chalk.green(includePayment ? "Yes" : "No")}`,
  );

  const confirm =
    options.yes ||
    (await prompts.confirm({
      message: "Generate service with these settings?",
    }));

  if (prompts.isCancel(confirm) || !confirm) {
    console.log(chalk.yellow("\nOperation cancelled."));
    process.exit(0);
  }

  // Run Turborepo generator
  const spinner = ora("Generating service files...").start();

  try {
    const generatorName = withTemporal
      ? "nestjs-temporal-service"
      : "nestjs-service";

    // Plop takes one answer for each prompt, in declaration order.
    await runGenerator(projectRoot, generatorName, [
      serviceName,
      port,
      descriptionInput,
      ...(withTemporal ? [workflowName] : []),
      includeEmail ? "yes" : "no",
      includePayment ? "yes" : "no",
    ]);

    spinner.succeed("Service files generated successfully!");

    // Show next steps
    console.log(chalk.cyan("\n✅ Service created successfully!\n"));
    console.log(chalk.white("Next steps:\n"));
    console.log(
      chalk.gray(
        `  1. Add to .env: ${chalk.yellow(`${serviceName.toUpperCase().replace(/-/g, "_")}_PORT=${port}`)}`,
      ),
    );
    console.log(
      chalk.gray(`  2. Install dependencies: ${chalk.yellow("pnpm install")}`),
    );
    console.log(
      chalk.gray(
        `  3. Start the service: ${chalk.yellow(`pnpm dev:${serviceName}`)}`,
      ),
    );
    console.log(
      chalk.gray(
        `\n  Service URL: ${chalk.blue(`http://localhost:${port}/${serviceName}`)}`,
      ),
    );
    console.log(
      chalk.gray(
        `  Swagger docs: ${chalk.blue(`http://localhost:${port}/${serviceName}/docs`)}`,
      ),
    );
    if (withTemporal) {
      console.log(
        chalk.gray(`  Temporal UI: ${chalk.blue("http://localhost:8080")}`),
      );
    }
  } catch (error) {
    spinner.fail("Failed to generate service");
    console.error(chalk.red("\nError:"), error);
    process.exit(1);
  }
}

async function generateWorkflow(
  projectRoot: string,
  options: GenerateOptions,
): Promise<void> {
  console.log(chalk.cyan("\n🔄 Adding new workflow...\n"));

  const temporalServices = getTemporalServices(projectRoot);

  if (temporalServices.length === 0) {
    console.error(
      chalk.red(
        "\nNo Temporal-enabled services found. Create one first with: projectx generate temporal-service",
      ),
    );
    process.exit(1);
  }

  // Get target service
  let serviceName = options.service;
  if (!serviceName) {
    const serviceInput = await prompts.select({
      message: "Which service should the workflow be added to?",
      options: temporalServices.map((s) => ({ value: s, label: s })),
    });

    if (prompts.isCancel(serviceInput)) {
      console.log(chalk.yellow("\nOperation cancelled."));
      process.exit(0);
    }

    serviceName = serviceInput;
  }

  if (!temporalServices.includes(serviceName)) {
    console.error(`No Temporal service named "${serviceName}"`);
    process.exit(1);
  }

  // Get workflow name
  let workflowName = options.name;
  if (!workflowName) {
    const nameInput = await prompts.text({
      message: "Workflow name (camelCase, e.g., checkout, refund):",
      placeholder: "myWorkflow",
      validate: (value) => {
        if (!value || value.trim() === "") return "Workflow name is required";
        if (!/^[a-z][a-zA-Z0-9]*$/.test(value)) {
          return "Must be camelCase";
        }
        return undefined;
      },
    });

    if (prompts.isCancel(nameInput)) {
      console.log(chalk.yellow("\nOperation cancelled."));
      process.exit(0);
    }

    workflowName = nameInput;
  }

  // Get description
  const description = `Handles ${workflowName} process`;
  const descriptionInput =
    options.description ??
    (options.yes
      ? description
      : await prompts.text({
          message: "Workflow description:",
          placeholder: description,
          defaultValue: description,
        }));

  if (prompts.isCancel(descriptionInput)) {
    console.log(chalk.yellow("\nOperation cancelled."));
    process.exit(0);
  }

  const spinner = ora("Generating workflow...").start();

  try {
    await runGenerator(projectRoot, "workflow", [
      serviceName,
      workflowName,
      descriptionInput,
    ]);

    spinner.succeed("Workflow generated successfully!");

    console.log(chalk.cyan("\n✅ Workflow created!\n"));
    console.log(
      chalk.gray(
        `  File: apps/${serviceName}/src/workflows/${workflowName}.workflow.ts`,
      ),
    );
    console.log(
      chalk.gray(
        "\n  Don't forget to add your activity proxies and implement the workflow logic.",
      ),
    );
  } catch (error) {
    spinner.fail("Failed to generate workflow");
    console.error(chalk.red("\nError:"), error);
    process.exit(1);
  }
}
