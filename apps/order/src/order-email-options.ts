// Both the normal workflow and a direct cancellation can observe the same order.
export function orderEmailOptions(referenceId: string) {
  return {
    workflowId: `order-email-${referenceId}`,
    workflowIdReusePolicy: "REJECT_DUPLICATE" as const,
    args: [referenceId] satisfies [string],
  };
}
