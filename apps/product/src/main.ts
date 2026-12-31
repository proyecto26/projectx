import { Logger } from "@nestjs/common";
import { bootstrapApp } from "@projectx/core";

import { AppModule } from "./app/app.module";

bootstrapApp(AppModule, { shutdownTimeoutMs: 9_000 }).catch((err: unknown) => {
  Logger.error(`⚠️ Application failed to start: ${String(err)}`);
  process.exit(1);
});
