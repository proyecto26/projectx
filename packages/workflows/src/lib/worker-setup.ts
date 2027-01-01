import type { ConfigService } from "@nestjs/config";
import {
  bundleWorkflowCode,
  NativeConnection,
  type NativeConnectionOptions,
  type WorkerOptions,
} from "@temporalio/worker";

import type { CreateWorkerOptions } from "./worker";

/** Returns the prebuilt bundle, or bundles `workflowsPath`. */
export async function resolveWorkflowBundle(
  options: CreateWorkerOptions,
): Promise<NonNullable<WorkerOptions["workflowBundle"]>> {
  const { workflowsPath, bundlerOptions, workflowBundle } = options;
  if (workflowBundle) {
    return workflowBundle;
  }
  if (!workflowsPath) {
    throw new Error("Either workflowsPath or workflowBundle is required");
  }
  return bundleWorkflowCode({ ...bundlerOptions, workflowsPath });
}

/** The server to reach, the same for the worker and the client. */
export function resolveConnectionOptions(
  config: ConfigService,
  { connectionOptions }: Pick<CreateWorkerOptions, "connectionOptions">,
): NativeConnectionOptions {
  return {
    ...connectionOptions,
    address: connectionOptions?.address ?? config.get<string>("temporal.host"),
  };
}

export function resolveNamespace(
  config: ConfigService,
  { namespace }: Pick<CreateWorkerOptions, "namespace">,
) {
  return namespace ?? config.get<string>("temporal.namespace");
}

/** Opens the connection a worker uses. The caller owns and closes it. */
export function connectWorker(
  config: ConfigService,
  options: CreateWorkerOptions,
): Promise<NativeConnection> {
  return NativeConnection.connect(resolveConnectionOptions(config, options));
}

export function resolveWorkerTarget(
  config: ConfigService,
  options: CreateWorkerOptions,
) {
  return {
    namespace: resolveNamespace(config, options),
    taskQueue:
      options.taskQueue ?? (config.get("temporal.taskQueue") as string),
  };
}
