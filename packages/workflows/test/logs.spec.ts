import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { type DefaultLogger, Runtime } from "@temporalio/worker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkerService } from "../src";
import { GreetingActivitiesService } from "./fixtures/activities";

const METHODS = ["verbose", "debug", "log", "warn", "error"] as const;

/** Starts a worker that can't connect, and returns the logger it gave Temporal. */
async function installedLogger(logLevel?: string) {
  const install = vi
    .spyOn(Runtime, "install")
    .mockReturnValue(undefined as unknown as Runtime);
  const service = new WorkerService(new ConfigService({ app: { logLevel } }), {
    activitiesService: new GreetingActivitiesService() as never,
    exitOnStartupFailure: false,
    startupRetry: { attempts: 1 },
  });
  await service.onModuleInit();
  await service.ready().catch(() => undefined);
  return install.mock.calls[0]?.[0].logger as DefaultLogger;
}

describe("logs of the Temporal worker", () => {
  let entries: Array<[string, Record<string, unknown>]>;

  beforeEach(() => {
    entries = [];
    vi.spyOn(Logger.prototype, "fatal").mockImplementation(() => undefined);
    for (const method of METHODS) {
      vi.spyOn(Logger.prototype, method).mockImplementation((entry) => {
        if (typeof entry === "object") entries.push([method, entry]);
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keep their level", async () => {
    const logger = await installedLogger("verbose");
    logger.trace("a");
    logger.debug("b");
    logger.info("c");
    logger.warn("d");
    logger.error("e");
    expect(entries.map(([method, { message }]) => [method, message])).toEqual([
      ["verbose", "a"],
      ["debug", "b"],
      ["log", "c"],
      ["warn", "d"],
      ["error", "e"],
    ]);
  });

  it.each([
    [undefined, ["log", "warn", "error"]],
    ["warn", ["warn", "error"]],
    ["fatal", ["error"]],
    ["unknown", ["log", "warn", "error"]],
  ])("are filtered with the level %s", async (level, expected) => {
    const logger = await installedLogger(level);
    logger.debug("a");
    logger.info("b");
    logger.warn("c");
    logger.error("d");
    expect(entries.map(([method]) => method)).toEqual(expected);
  });

  it("include the reason of a failure and its attributes", async () => {
    const logger = await installedLogger();
    logger.warn("Activity failed", {
      activityType: "charge",
      error: new Error("Card service is down"),
    });
    const [, entry] = entries[0] ?? [];
    expect(entry).toMatchObject({
      message: "Activity failed",
      activityType: "charge",
    });
    expect(entry?.error).toContain("Card service is down");
  });
});
