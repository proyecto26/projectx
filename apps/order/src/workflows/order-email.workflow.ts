import { proxyActivities } from "@temporalio/workflow";
import type { ActivitiesService } from "../main";

// Delivery has its own retry budget. Never rerun settlement to resend an email.
const delivery = proxyActivities<ActivitiesService>({
  startToCloseTimeout: "30s",
  scheduleToCloseTimeout: "10m",
  retry: { initialInterval: "5s", maximumInterval: "1m", maximumAttempts: 6 },
});

export async function deliverOrderEmail(referenceId: string) {
  await delivery.sendOrderEmail(referenceId);
}

export async function deliverRefundEmail(
  referenceId: string,
  refundId: string,
) {
  await delivery.sendRefundEmail(referenceId, refundId);
}
