// Every event about a refund tries to start this. Only the first one does.
export function refundEmailOptions(referenceId: string, refundId: string) {
  return {
    workflowId: `refund-email-${refundId}`,
    workflowIdReusePolicy: "REJECT_DUPLICATE" as const,
    args: [referenceId, refundId] satisfies [string, string],
  };
}

// Both the normal workflow and a direct cancellation can observe the same order.
export function orderEmailOptions(referenceId: string) {
  return {
    workflowId: `order-email-${referenceId}`,
    workflowIdReusePolicy: "REJECT_DUPLICATE" as const,
    args: [referenceId] satisfies [string],
  };
}
