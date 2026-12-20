import {
  type WorkflowInterceptorsFactory,
  workflowInfo,
} from "@temporalio/workflow";

// The test server does not skip time while an activity waits for a poller.
export const interceptors: WorkflowInterceptorsFactory = () => ({
  outbound: [
    {
      scheduleActivity(input, next) {
        if (
          workflowInfo().workflowId !== "no-worker" ||
          input.activityType !== "embedAssets"
        )
          return next(input);
        return next({
          ...input,
          options: { ...input.options, scheduleToStartTimeout: "1s" },
        });
      },
    },
  ],
});
