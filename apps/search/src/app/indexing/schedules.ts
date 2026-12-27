import {
  type Client,
  ScheduleAlreadyRunning,
  ScheduleNotFoundError,
  type ScheduleOptions,
  ScheduleOverlapPolicy,
} from "@temporalio/client";

const MINUTE = 60_000;

/** Every periodic scan. The nightly times are UTC. */
export function searchSchedules(profileId: number) {
  const schedule = (
    scheduleId: string,
    spec: ScheduleOptions["spec"],
    workflowType: string,
    args: unknown[],
    catchupWindow: number,
  ) => ({
    scheduleId,
    spec,
    action: {
      type: "startWorkflow" as const,
      workflowType,
      taskQueue: "search",
      args,
    },
    // The next tick covers what a missed one would have found
    policies: { overlap: ScheduleOverlapPolicy.SKIP, catchupWindow },
  });
  return [
    schedule(
      "search-repair-assets",
      { intervals: [{ every: 5 * MINUTE }] },
      "repairAssets",
      [{ profileId }],
      MINUTE,
    ),
    schedule(
      "search-reconcile-products",
      { intervals: [{ every: MINUTE }] },
      "requestReconciliation",
      [{ full: false }],
      MINUTE,
    ),
    schedule(
      "search-embed-texts",
      { intervals: [{ every: MINUTE }] },
      "embedProductTexts",
      [],
      MINUTE,
    ),
    schedule(
      "search-reconcile-all",
      { calendars: [{ hour: 3, minute: 15 }] },
      "requestReconciliation",
      [{ full: true }],
      12 * 60 * MINUTE,
    ),
    schedule(
      "search-sweep-orphans",
      { calendars: [{ hour: 4, minute: 15 }] },
      "sweepOrphans",
      [],
      12 * 60 * MINUTE,
    ),
  ];
}

/**
 * Creates the missing schedules. With `refresh` it also updates the existing
 * ones to this version and profile, keeping a pause made by an operator.
 *
 * A missing schedule means a new environment or a Temporal server that lost
 * its state, and with it every dispatch. `onMissing` runs before the first
 * creation, so a crash in between repeats it.
 */
export async function ensureSchedules(
  { schedule: client }: Pick<Client, "schedule">,
  profileId: number,
  refresh: boolean,
  onMissing: () => Promise<unknown>,
) {
  let reported = false;
  for (const options of searchSchedules(profileId)) {
    const { scheduleId, ...definition } = options;
    const handle = client.getHandle(scheduleId);
    try {
      if (refresh)
        await handle.update(({ state }) => ({ ...definition, state }));
      else await handle.describe();
    } catch (error) {
      if (!(error instanceof ScheduleNotFoundError)) throw error;
      if (!reported) await onMissing();
      reported = true;
      await client.create(options).catch((creation: unknown) => {
        // Another replica was faster
        if (!(creation instanceof ScheduleAlreadyRunning)) throw creation;
      });
    }
  }
}
