import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  bundleWorkflowCode,
  DefaultLogger,
  Runtime,
  Worker,
} from "@temporalio/worker";
import { beforeAll, describe, expect, it } from "vitest";

const directory = path.join(__dirname, "histories");
const histories = readdirSync(directory);

/**
 * Histories recorded before reconciliation used the bulk lane, on a local
 * Temporal server. Runs like these may be open during a deployment, so a
 * workflow change must still replay them. Add a recording when a workflow
 * gains a path. Never edit one.
 */
describe("recorded histories", () => {
  let workflowBundle: { code: string };
  beforeAll(async () => {
    const logger = new DefaultLogger("ERROR");
    Runtime.install({ logger });
    workflowBundle = await bundleWorkflowCode({
      workflowsPath: path.join(__dirname, "../src/workflows/index.ts"),
      logger,
    });
  }, 180000);

  it.each(histories)("replays %s", async (file) => {
    const history: unknown = JSON.parse(
      readFileSync(path.join(directory, file), "utf8"),
    );
    await expect(
      Worker.runReplayHistory({ workflowBundle }, history),
    ).resolves.toBeUndefined();
  }, 60000);
});
