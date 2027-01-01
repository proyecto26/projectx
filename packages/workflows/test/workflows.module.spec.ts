import { ConfigService } from "@nestjs/config";
import { describe, expect, it } from "vitest";

import { WORKER_OPTIONS_TOKEN, WorkflowsModule } from "../src";
import { GreetingActivitiesService } from "./fixtures/activities";

// `pnpm typecheck` covers that these factories compile
describe("WorkflowsModule.registerAsync", () => {
  it("accepts a factory with several typed dependencies", () => {
    const useFactory = (
      activitiesService: GreetingActivitiesService,
      config: ConfigService,
    ) => ({ activitiesService, taskQueue: config.get<string>("queue") });
    const inject = [GreetingActivitiesService, ConfigService];

    const module = WorkflowsModule.registerAsync({ inject, useFactory });
    expect(module.providers).toContainEqual({
      provide: WORKER_OPTIONS_TOKEN,
      inject,
      useFactory,
    });
  });

  it("accepts an asynchronous one", () => {
    const module = WorkflowsModule.registerAsync({
      inject: [GreetingActivitiesService, ConfigService],
      useFactory: async (
        activitiesService: GreetingActivitiesService,
        config: ConfigService,
      ) => ({ activitiesService, taskQueue: config.get<string>("queue") }),
    });
    expect(module.module).toBe(WorkflowsModule);
  });
});
