import type { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ensureSchedules,
  searchSchedules,
} from "../src/app/indexing/schedules";

/** On a local server, because the time skipping one has no schedules */
describe("schedules", () => {
  let env: TestWorkflowEnvironment;
  let client: Client;
  beforeAll(async () => {
    Runtime.install({ logger: new DefaultLogger("ERROR") });
    env = await TestWorkflowEnvironment.createLocal();
    client = env.client;
  }, 180000);
  afterAll(async () => {
    await env?.teardown();
  });

  it("are created once, follow the profile, keep a pause and come back when they are lost", async () => {
    const onMissing = vi.fn(async () => {});
    // A failure before the first creation leaves everything to the next try
    onMissing.mockRejectedValueOnce(new Error("database down"));
    await expect(ensureSchedules(client, 7, true, onMissing)).rejects.toThrow(
      "database down",
    );
    await ensureSchedules(client, 7, true, onMissing);
    await ensureSchedules(client, 7, false, onMissing);
    expect(onMissing).toHaveBeenCalledTimes(2);

    const repair = client.schedule.getHandle("search-repair-assets");
    const nightly = client.schedule.getHandle("search-reconcile-all");
    expect((await repair.describe()).action.args).toEqual([{ profileId: 7 }]);
    await nightly.pause("maintenance");

    await ensureSchedules(client, 8, true, onMissing);
    expect((await repair.describe()).action.args).toEqual([{ profileId: 8 }]);
    expect((await repair.describe()).state.paused).toBe(false);
    const { state, spec } = await nightly.describe();
    expect(state).toMatchObject({ paused: true, note: "maintenance" });
    expect(spec.calendars).toHaveLength(1);
    expect(onMissing).toHaveBeenCalledTimes(2);

    for (const { scheduleId } of searchSchedules(8))
      await client.schedule.getHandle(scheduleId).delete();
    await ensureSchedules(client, 8, false, onMissing);
    expect(onMissing).toHaveBeenCalledTimes(3);
    for (const { scheduleId } of searchSchedules(8))
      await client.schedule.getHandle(scheduleId).describe();
  }, 60000);
});
