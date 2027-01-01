import { Logger } from "@nestjs/common";
import { bootstrapApp } from "@projectx/core";
import { WorkerService } from "@proyecto26/temporal-workflows";

import { AppModule } from "./app/app.module";

// Export activities to be used in workflows
export * from "./app/activities/activities.service";

bootstrapApp(AppModule, {
  worker: WorkerService,
  shutdownTimeoutMs: 9_000,
}).catch((err: unknown) => {
  Logger.error(`⚠️ Application failed to start: ${err}`);
  process.exit(1);
});
