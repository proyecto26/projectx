// A small service for shutdown.test.mjs. It runs in its own process.
import { createRequire } from "node:module";

// The services are CommonJS, so load the same build they use.
const require = createRequire(import.meta.url);
const { Injectable, Module } = require("@nestjs/common");
const { ConfigModule } = require("@nestjs/config");
const { LoggerModule } = require("nestjs-pino");
const { bootstrapApp } = require("@projectx/core");

const app = {
  port: 0,
  environment: "production",
  apiPrefix: "test",
};

class Worker {
  async onModuleDestroy() {
    if (process.env.WORKER !== "stalled") return;
    // Keep the process busy, like a worker that never finishes its activity.
    setInterval(() => undefined, 1000);
    await new Promise(() => undefined);
  }
}
Injectable()(Worker);

class AppModule {}
Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [() => ({ app })],
    }),
    LoggerModule.forRoot(),
  ],
  providers: [Worker],
})(AppModule);

await bootstrapApp(AppModule, { shutdownTimeoutMs: 1500 });
