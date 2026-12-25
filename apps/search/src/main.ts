import "reflect-metadata";
import { Logger, Module } from "@nestjs/common";
import { bootstrapApp } from "@projectx/core";
import { load } from "dotenv-mono";

import { AppModule } from "./app/app.module";
import { IndexingWorkerService } from "./app/indexing/indexing-worker.service";
import { httpConfig } from "./config";

/** Limit of the shutdown after the worker died */
const EXIT_TIMEOUT_MS = 10_000;

async function main() {
  // The root .env for local runs; compose and deployments set the environment
  load();

  @Module({ imports: [AppModule.forConfig(httpConfig(process.env))] })
  class RootModule {}

  const app = await bootstrapApp(RootModule);
  // Always (not only in development): requests and activities drain on SIGTERM
  app.enableShutdownHooks();

  // The restart policy brings back a process whose worker died
  await app.get(IndexingWorkerService).died;
  setTimeout(() => process.exit(1), EXIT_TIMEOUT_MS).unref();
  await app.close();
  process.exit(1);
}

main().catch((error: unknown) => {
  Logger.error(`⚠️ Search failed to start: ${String(error)}`);
  process.exit(1);
});
