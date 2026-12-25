import { ScheduleOverlapPolicy } from "@temporalio/client";
import { describe, expect, it } from "vitest";
import { repairSchedule, searchConfig } from "../src/worker";

const env = {
  DATABASE_URL: "postgres://localhost/test",
  TEMPORAL_HOST: "localhost:7233",
  SEARCH_PROFILE_ID: "7",
  S3_BUCKET: "assets",
  S3_REGION: "us-east-1",
};
describe("search worker configuration", () => {
  it("defaults to an empty origin allowlist and isolates schedule inputs", () => {
    const config = searchConfig(env);
    expect(config.originHosts).toEqual([]);
    expect(repairSchedule(config.profileId)).toEqual({
      scheduleId: "search-repair-assets",
      spec: { intervals: [{ every: 300000 }] },
      action: {
        type: "startWorkflow",
        taskQueue: "search",
        workflowType: "repairAssets",
        args: [{ profileId: 7 }],
      },
      policies: { overlap: ScheduleOverlapPolicy.SKIP },
    });
  });
  it.each([
    "",
    "-1",
    "1.1",
    "2147483648",
  ])("rejects invalid profile %s", (id) => {
    expect(() => searchConfig({ ...env, SEARCH_PROFILE_ID: id })).toThrow(
      "SEARCH_PROFILE_ID",
    );
  });
  it("rejects partial storage credentials", () => {
    expect(() => searchConfig({ ...env, S3_ACCESS_KEY_ID: "test" })).toThrow(
      "Incomplete S3",
    );
  });
});
