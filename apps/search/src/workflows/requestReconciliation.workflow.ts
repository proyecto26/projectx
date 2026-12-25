import {
  ApplicationFailure,
  getExternalWorkflowHandle,
  isCancellation,
  log,
  ParentClosePolicy,
  startChild,
} from "@temporalio/workflow";
import {
  reconcileProductAssets,
  requestFullScan,
} from "./reconcileProductAssets.workflow";

/** Schedules can't start a fixed workflow ID, so their ticks run this */
export const RECONCILIATION_ID = "reconcile-product-assets";

/**
 * Starts the only reconciliation scan. When one is running, a full request is
 * handed to it and an incremental one is already covered.
 */
export async function requestReconciliation({
  full,
}: {
  full: boolean;
}): Promise<void> {
  // The running scan can finish between both calls
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await startChild(reconcileProductAssets, {
        workflowId: RECONCILIATION_ID,
        args: [{ full }],
        parentClosePolicy: ParentClosePolicy.ABANDON,
        // A failed run keeps its input, and with it a pending full scan
        retry: {
          initialInterval: "1m",
          backoffCoefficient: 1,
          maximumAttempts: 60,
        },
      });
      return;
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          error.name === "WorkflowExecutionAlreadyStartedError"
        )
      )
        throw error;
    }
    if (!full) return;
    try {
      await getExternalWorkflowHandle(RECONCILIATION_ID).signal(
        requestFullScan,
      );
      return;
    } catch (error) {
      if (isCancellation(error)) throw error;
      log.info("The scan finished before the full request reached it");
    }
  }
  throw ApplicationFailure.nonRetryable(
    "The full reconciliation could not be requested",
    "ReconciliationBusy",
  );
}
