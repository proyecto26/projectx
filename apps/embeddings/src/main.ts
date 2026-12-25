import { Logger, Module } from "@nestjs/common";
import { bootstrapApp } from "@projectx/core";
import { load } from "dotenv-mono";

import { AppModule } from "./app.module";
import { loadEmbedConfig } from "./config/embed.config";
import { WorkersService } from "./image/workers.service";

/** Limit of the shutdown after a worker died */
const EXIT_TIMEOUT_MS = 10_000;

async function main() {
  // The root .env for local runs; compose and deployments set the environment
  load();
  const config = loadEmbedConfig();

  @Module({ imports: [AppModule.forConfig(config)] })
  class RootModule {}

  const app = await bootstrapApp(RootModule);
  // Always (not only in development): workers drain on SIGTERM before exit
  app.enableShutdownHooks();
  if (config.role === "text") return;

  // The restart policy brings back a process whose worker died
  await app.get(WorkersService).died;
  setTimeout(() => process.exit(1), EXIT_TIMEOUT_MS).unref();
  await app.close();
  process.exit(1);
}

main().catch((err: unknown) => {
  Logger.error(`⚠️ Embeddings failed to start: ${String(err)}`);
  process.exit(1);
});
