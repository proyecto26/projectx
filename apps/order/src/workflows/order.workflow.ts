// Typescript alias issue while importing files from other libraries from workflows.
import {
  CancelledException,
  cancelWorkflowSignal,
  createOrderUpdate,
  getOrderStateQuery,
  getWorkflowIdByPaymentOrder,
  ORDER_TIMEOUT,
  OrderProcessPaymentStatus,
  type OrderWorkflowData,
  PRODUCT_UNAVAILABLE,
  paymentProgressSignal,
  paymentWebHookEventSignal,
  UnkownException,
} from "@projectx/core/workflows";
import type { OrderStatusResponseDto } from "@projectx/models";
import { OrderStatus } from "@projectx/models/enums";
import {
  ActivityFailure,
  ApplicationFailure,
  allHandlersFinished,
  type ChildWorkflowHandle,
  condition,
  log,
  patched,
  proxyActivities,
  setHandler,
  startChild,
} from "@temporalio/workflow";
import { WorkflowStream } from "@temporalio/workflow-streams/workflow";
import type { ActivitiesService } from "../main";
import { orderEmailOptions } from "../order-email-options";
import { deliverOrderEmail } from "./order-email.workflow";
import { processPayment } from "./process-payment.workflow";

const legacyActivities = proxyActivities<ActivitiesService>({
  startToCloseTimeout: "5 seconds",
  retry: {
    initialInterval: "2s",
    maximumInterval: "10s",
    maximumAttempts: 10,
    backoffCoefficient: 1.5,
    nonRetryableErrorTypes: [UnkownException.name],
  },
});

// Bound the whole update, including queueing, retries and a stalled provider.
const setup = proxyActivities<ActivitiesService>({
  scheduleToCloseTimeout: "5s",
  retry: { initialInterval: "200ms", maximumAttempts: 2 },
});

// A charge or an abandoned checkout must survive a database outage. Neither
// activity retries charging the customer. No schedule or attempt limit.
const settlement = proxyActivities<ActivitiesService>({
  startToCloseTimeout: "30s",
  retry: { initialInterval: "2s", maximumInterval: "1m" },
});

async function notifyBuyer(referenceId: string) {
  if (!patched("order-email-v1")) return;
  try {
    // Wait for Temporal to accept the child, never for the mail provider.
    await startChild(deliverOrderEmail, {
      ...orderEmailOptions(referenceId),
      parentClosePolicy: "ABANDON",
    });
  } catch {
    log.warn("Order email was not started");
  }
}

const initialState: Partial<OrderStatusResponseDto> = {
  status: OrderStatus.Pending,
  referenceId: "",
};

type PaymentWorkflowHandle = ChildWorkflowHandle<typeof processPayment>;

/** The failure of an order whose products can't be sold, if that's what happened */
function productRejection(error: unknown): ApplicationFailure | undefined {
  const failure = error instanceof ActivityFailure ? error.cause : error;
  if (
    failure instanceof ApplicationFailure &&
    failure.type === PRODUCT_UNAVAILABLE
  ) {
    return failure;
  }
  return undefined;
}

export async function createOrder(
  data: OrderWorkflowData,
  state = { ...initialState },
): Promise<void> {
  const stream = new WorkflowStream();
  const publishState = () =>
    stream.topic<Partial<OrderStatusResponseDto>>("state").publish(state);

  state.referenceId = data.order.referenceId;
  let isCreatingOrder = false;
  let setupFailed = false;
  // Its products can't be sold, so the order will never exist
  let rejection: ApplicationFailure | undefined;
  // Define references to child workflows
  let processPaymentWorkflow: PaymentWorkflowHandle | undefined;

  let isCancelRequested = false;
  // Events for the payment process, kept in order until it exists
  const pendingEvents: unknown[] = [];
  let isPaymentOver = false;
  // One at a time, so the payment process gets them in order
  let forwarding: Promise<void> = Promise.resolve();
  const forward = (send: (child: PaymentWorkflowHandle) => Promise<void>) => {
    const child = processPaymentWorkflow;
    if (!child) return;
    forwarding = forwarding
      .then(() => send(child))
      .catch((error: unknown) =>
        // It already closed, after settling the payment with the provider
        log.warn("Couldn't reach the payment process", { error }),
      );
  };

  // Attach queries, signals and updates
  setHandler(getOrderStateQuery, () => state as OrderStatusResponseDto);
  setHandler(cancelWorkflowSignal, () => {
    // Cleanup already reconciles any attached intent, even if the customer leaves.
    if (setupFailed) return;
    log.info("Requesting order cancellation");
    // While it's being created, its payment may exist already: remember the request
    if (!state?.orderId && !isCreatingOrder) {
      throw ApplicationFailure.nonRetryable(
        CancelledException.name,
        "Order cancelled",
      );
    }
    // Remembered, as the payment process may still be starting
    isCancelRequested = true;
    if (processPaymentWorkflow) {
      forward((child) => child.signal(cancelWorkflowSignal));
    } else {
      log.info("The payment process isn't running");
    }
  });
  setHandler(paymentWebHookEventSignal, (event) => {
    if (processPaymentWorkflow) {
      forward((child) => child.signal(paymentWebHookEventSignal, event));
    } else if (!isPaymentOver) {
      pendingEvents.push(event);
    } else {
      log.warn("The payment process already finished");
    }
  });
  // The payment process decides, this only shows it to the customer
  setHandler(paymentProgressSignal, (failure) => {
    state.paymentFailure = failure;
    publishState();
  });
  // Create the order and the payment intent with the payment provider
  setHandler(createOrderUpdate, async () => {
    const bounded = patched("bounded-payment-setup-v1");
    if (bounded && (isCreatingOrder || setupFailed || state.orderId)) {
      throw ApplicationFailure.nonRetryable("Checkout already started");
    }
    isCreatingOrder = true;
    try {
      const creation = bounded ? setup : legacyActivities;
      const { order, clientSecret } = await creation.createOrder(data);
      state.orderId = order.id;
      state.referenceId = order.referenceId;
      if (clientSecret) {
        state.clientSecret = clientSecret;
      }
      publishState();
      return state as OrderStatusResponseDto;
    } catch (error) {
      rejection = productRejection(error);
      if (rejection) {
        state.status = OrderStatus.Failed;
        publishState();
        // The caller gets the reason and the product ids, not the activity wrapper
        throw rejection;
      }
      if (bounded) {
        // Release the HTTP caller now. Durable cleanup runs outside the update.
        setupFailed = true;
        throw ApplicationFailure.nonRetryable(
          "Checkout unavailable",
          "PaymentSetupFailed",
        );
      }
      throw error;
    } finally {
      isCreatingOrder = false;
    }
  });

  // Wait the order to be ready to be processed
  const orderCreated = await condition(
    () => !!state?.orderId || !!rejection || setupFailed,
    ORDER_TIMEOUT,
  );

  // Wait for the update to finish. A subscriber waiting for new items also counts
  // as a running handler, so the stream can't wait for all of them at this point.
  await condition(() => !isCreatingOrder);

  if (rejection) {
    // Nothing was created: close now instead of waiting for the timeout
    stream.detachPollers();
    await condition(allHandlersFinished);
    throw ApplicationFailure.nonRetryable(
      rejection.message,
      PRODUCT_UNAVAILABLE,
    );
  }

  if (setupFailed) {
    isPaymentOver = true;
    const outcome = await settlement.resolveFailedSetup(
      data.user.id,
      data.order.referenceId,
    );
    state.orderId = outcome.orderId;
    state.status = outcome.status;
    publishState();
    stream.detachPollers();
    await condition(allHandlersFinished);
    if (outcome.orderId) await notifyBuyer(data.order.referenceId);
    if (state.status === OrderStatus.Confirmed) return;
    throw ApplicationFailure.nonRetryable(
      "Checkout unavailable",
      "PaymentSetupFailed",
    );
  }

  if (!orderCreated || !state?.orderId) {
    throw ApplicationFailure.nonRetryable(
      UnkownException.name,
      "Order creation timed out",
    );
  }

  try {
    // First step - Process payment
    if (state.status === OrderStatus.Pending) {
      processPaymentWorkflow = await startChild(processPayment, {
        args: [data],
        workflowId: getWorkflowIdByPaymentOrder(state.referenceId),
      });
      for (const event of pendingEvents.splice(0)) {
        forward((child) =>
          child.signal(paymentWebHookEventSignal, event as never),
        );
      }
      if (isCancelRequested) {
        forward((child) => child.signal(cancelWorkflowSignal));
      }
      const processPaymentResult = await processPaymentWorkflow.result();
      // Late events have nowhere to go, as it settled the payment before closing
      processPaymentWorkflow = undefined;
      isPaymentOver = true;
      // Patch at settlement so already-running payments can use durable retries.
      const reporting = patched("durable-payment-settlement-v1")
        ? settlement
        : legacyActivities;
      if (processPaymentResult.status !== OrderProcessPaymentStatus.SUCCESS) {
        // The customer sees why it ended, a cancellation isn't a failed payment
        const endStatus =
          processPaymentResult.status === OrderProcessPaymentStatus.CANCELLED
            ? OrderStatus.Cancelled
            : OrderStatus.Failed;
        // Report payment failure before throwing the error
        await reporting.reportPaymentFailed(state.orderId, endStatus);
        state.status = endStatus;
        publishState();
        await notifyBuyer(data.order.referenceId);
        throw ApplicationFailure.nonRetryable(
          UnkownException.name,
          "Payment failed",
        );
      }
      await reporting.reportPaymentConfirmed(state.orderId);
      state.paymentFailure = undefined;
      state.status = OrderStatus.Confirmed;
      publishState();
      await notifyBuyer(data.order.referenceId);
    }

    // TODO: Second step - Ship the order
  } finally {
    // Answer the waiting subscribers before the workflow closes
    stream.detachPollers();
    await forwarding;
    await condition(allHandlersFinished);
  }
}
