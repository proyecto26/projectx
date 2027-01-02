import path from "node:path";
import {
  cancelWorkflowSignal,
  createOrderUpdate,
  getOrderStateQuery,
  type PaymentWebhookEvent,
  PROCESS_PAYMENT_TIMEOUT,
  PRODUCT_UNAVAILABLE,
  paymentWebHookEventSignal,
} from "@projectx/core/workflows";
import { WorkflowFailedError } from "@temporalio/client";
import {
  ApplicationFailure,
  WorkflowExecutionAlreadyStartedError,
} from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
  bundleWorkflowCode,
  DefaultLogger,
  PromiseCompletionTimeoutError,
  Runtime,
  Worker,
} from "@temporalio/worker";

import { refundEmailOptions } from "../order-email-options";
import { createOrder } from "./order.workflow";
import { deliverRefundEmail } from "./order-email.workflow";

// Runs both workflows on a real Temporal test server, with time skipping and the
// activities replaced, so the order of signals, timers and replay are real

const taskQueue = "payment-test";
let env: TestWorkflowEnvironment;
let workflowBundle: { code: string };
let nextId = 0;

let active: { worker: Worker; done: Promise<void> } | undefined;
let activities: ReturnType<typeof makeActivities>;

const makeActivities = () => ({
  createOrder: jest.fn(async (data: { order: { referenceId: string } }) => ({
    order: { id: 1, referenceId: data.order.referenceId },
    clientSecret: "secret",
  })),
  resolveFailedSetup: jest.fn(async () => ({ orderId: 1, status: "Failed" })),
  sendOrderEmail: jest
    .fn<Promise<void>, [string]>()
    .mockResolvedValue(undefined),
  sendRefundEmail: jest
    .fn<Promise<void>, [string, string]>()
    .mockResolvedValue(undefined),
  cancelPayment: jest.fn(async () => "cancelled"),
  reportPaymentFailed: jest.fn(async () => undefined),
  reportPaymentConfirmed: jest.fn(async () => undefined),
});

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("WARN") });
  workflowBundle = await bundleWorkflowCode({
    workflowsPath: path.join(__dirname, "index.ts"),
    logger: {
      log() {},
      trace() {},
      debug() {},
      info() {},
      warn() {},
      error() {},
    },
  });
}, 240_000);

beforeEach(async () => {
  // An interrupted test can leave open workflows and queued mock responses.
  activities = makeActivities();
  env = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterEach(async () => {
  try {
    // Jest timeouts do not reject the callback passed to runUntil.
    if (active) {
      const { worker, done } = active;
      if (worker.getState() === "RUNNING") worker.shutdown();
      await done.catch((error: unknown) => {
        // Shutting down a worker with a pending callback rejects runUntil.
        if (!(error instanceof PromiseCompletionTimeoutError)) throw error;
      });
    }
  } finally {
    await env?.teardown();
  }
}, 60_000);

const event = (
  type: string,
  failure?: PaymentWebhookEvent["failure"],
): PaymentWebhookEvent => ({
  id: `evt_${++nextId}`,
  type,
  provider: "Stripe",
  data: {
    id: "pi_1",
    amount: 100,
    currency: "usd",
    status: "requires_payment_method",
    metadata: { userId: 1, referenceId: "ref" },
  },
  failure,
});

const declined = (attempt: string, retryable = true) =>
  event("payment_intent.payment_failed", {
    attempt,
    reason: retryable ? ("insufficient_funds" as never) : ("declined" as never),
    retryable,
  });

async function withWorker(run: () => Promise<void>) {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    workflowBundle,
    activities,
  });
  const done = worker.runUntil(run);
  active = { worker, done };
  try {
    await done;
  } finally {
    active = undefined;
  }
}

async function startOrder(
  options: { beforeCreating?: PaymentWebhookEvent[] } = {},
) {
  const referenceId = `ref-${++nextId}`;
  const handle = await env.client.workflow.start(createOrder, {
    taskQueue,
    workflowId: `order-${referenceId}`,
    args: [{ user: { id: 1 }, order: { referenceId, items: [] } } as never],
  });
  for (const early of options.beforeCreating ?? []) {
    await handle.signal(paymentWebHookEventSignal, early);
  }
  await handle.executeUpdate(createOrderUpdate);
  return handle;
}

// The child exists once the parent started it, and webhooks need it to arrive
async function untilPaymentStarted(referenceId: string) {
  for (let i = 0; i < 50; i++) {
    try {
      await env.client.workflow.getHandle(`payment-${referenceId}`).describe();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("The payment process didn't start");
}

const referenceOf = (workflowId: string) => workflowId.replace(/^order-/, "");

async function expectRetryableDecline(
  handle: Awaited<ReturnType<typeof startOrder>>,
) {
  let state = await handle.query(getOrderStateQuery);
  for (let i = 0; i < 50 && !state.paymentFailure; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    state = await handle.query(getOrderStateQuery);
  }
  expect(state.paymentFailure).toEqual({
    reason: "insufficient_funds",
    attempts: 1,
    retryable: true,
  });
}

// The histories of the order and of its payment process replay with this code
async function replayBoth(orderWorkflowId: string) {
  for (const workflowId of [
    orderWorkflowId,
    `payment-${referenceOf(orderWorkflowId)}`,
  ]) {
    const history = await env.client.workflow
      .getHandle(workflowId)
      .fetchHistory();
    await Worker.runReplayHistory({ workflowBundle }, history);
  }
}

const emailFor = (workflowId: string) =>
  env.client.workflow.getHandle(`order-email-${referenceOf(workflowId)}`);

describe("payments on a Temporal server", () => {
  it("sends one email per refund, however many events arrive", async () => {
    activities.sendRefundEmail.mockRejectedValueOnce(
      new Error("Provider away"),
    );
    await withWorker(async () => {
      const start = (refundId: string) =>
        env.client.workflow.start(deliverRefundEmail, {
          ...refundEmailOptions("ref", refundId),
          taskQueue,
        });
      await (await start("re_1")).result();
      await expect(start("re_1")).rejects.toBeInstanceOf(
        WorkflowExecutionAlreadyStartedError,
      );
      await (await start("re_2")).result();
      expect(activities.sendRefundEmail.mock.calls).toEqual([
        ["ref", "re_1"],
        ["ref", "re_1"],
        ["ref", "re_2"],
      ]);
    });
  }, 60_000);

  it("keeps the charge confirmed when receipt delivery fails", async () => {
    activities.sendOrderEmail
      .mockRejectedValueOnce(new Error("Temporary delivery failure"))
      .mockRejectedValueOnce(
        ApplicationFailure.nonRetryable("Delivery rejected"),
      );
    await withWorker(async () => {
      const paid = event("payment_intent.succeeded");
      const handle = await startOrder({ beforeCreating: [paid, paid] });
      await handle.result();
      const delivery = emailFor(handle.workflowId);
      await expect(delivery.result()).rejects.toThrow();
      expect(activities.sendOrderEmail.mock.calls).toEqual([
        [referenceOf(handle.workflowId)],
        [referenceOf(handle.workflowId)],
      ]);
      expect((await handle.query(getOrderStateQuery)).status).toBe("Confirmed");
      expect(activities.reportPaymentConfirmed).toHaveBeenCalledTimes(1);
      expect(activities.reportPaymentFailed).not.toHaveBeenCalled();
      await Worker.runReplayHistory(
        { workflowBundle },
        await delivery.fetchHistory(),
      );
      await replayBoth(handle.workflowId);
    });
  }, 60_000);

  it("keeps both query and stream pending until a charge is durably recorded", async () => {
    const report = activities.reportPaymentConfirmed;
    for (let i = 0; i < 12; i++)
      report.mockRejectedValueOnce(new Error("Database unavailable"));
    await withWorker(async () => {
      const handle = await startOrder();
      await untilPaymentStarted(referenceOf(handle.workflowId));
      const offset = () =>
        handle.query<number>("__temporal_workflow_stream_offset");
      const pending = await offset();
      const start = await env.currentTimeMs();
      await handle.signal(
        paymentWebHookEventSignal,
        event("payment_intent.succeeded"),
      );
      for (let i = 0; i < 50 && !report.mock.calls.length; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(report).toHaveBeenCalledWith(1);
      expect((await handle.query(getOrderStateQuery)).status).toBe("Pending");
      expect(await offset()).toBe(pending);
      expect(activities.sendOrderEmail).not.toHaveBeenCalled();
      await handle.result();
      expect((await env.currentTimeMs()) - start).toBeGreaterThan(180_000);
      expect(report).toHaveBeenCalledTimes(13);
      expect((await handle.query(getOrderStateQuery)).status).toBe("Confirmed");
      expect(await offset()).toBe(pending + 1);
      await emailFor(handle.workflowId).result();
      expect(activities.sendOrderEmail).toHaveBeenCalledTimes(1);
      expect(activities.createOrder).toHaveBeenCalledTimes(1);
      expect(activities.cancelPayment).not.toHaveBeenCalled();
      await replayBoth(handle.workflowId);
    });
  }, 60_000);

  it("also persists a cancellation after a long database outage", async () => {
    for (let i = 0; i < 12; i++)
      activities.reportPaymentFailed.mockRejectedValueOnce(
        new Error("Database unavailable"),
      );
    await withWorker(async () => {
      const handle = await startOrder();
      await handle.signal(cancelWorkflowSignal);
      await expect(handle.result()).rejects.toThrow();
      expect(activities.reportPaymentFailed).toHaveBeenCalledTimes(13);
      await emailFor(handle.workflowId).result();
      expect(activities.sendOrderEmail).toHaveBeenCalledTimes(1);
      expect(activities.cancelPayment).toHaveBeenCalledTimes(1);
      expect((await handle.query(getOrderStateQuery)).status).toBe("Cancelled");
      await replayBoth(handle.workflowId);
    });
  }, 60_000);

  it("releases the buyer before durable setup cleanup and permits a fresh checkout", async () => {
    activities.createOrder
      .mockRejectedValueOnce(new Error("Stripe unavailable"))
      .mockRejectedValueOnce(new Error("Stripe unavailable"));
    for (let i = 0; i < 12; i++)
      activities.resolveFailedSetup.mockRejectedValueOnce(
        new Error("Database unavailable"),
      );
    await withWorker(async () => {
      const referenceId = `ref-${++nextId}`;
      const handle = await env.client.workflow.start(createOrder, {
        taskQueue,
        workflowId: `order-${referenceId}`,
        args: [{ user: { id: 1 }, order: { referenceId, items: [] } } as never],
      });
      const start = await env.currentTimeMs();
      await expect(
        handle.executeUpdate(createOrderUpdate),
      ).rejects.toMatchObject({ cause: { type: "PaymentSetupFailed" } });
      expect((await env.currentTimeMs()) - start).toBeLessThan(6_000);
      expect(activities.createOrder).toHaveBeenCalledTimes(2);
      await handle.signal(cancelWorkflowSignal);
      expect((await handle.query(getOrderStateQuery)).status).toBe("Pending");
      await expect(handle.result()).rejects.toMatchObject({
        cause: { type: "PaymentSetupFailed" },
      });
      expect(activities.resolveFailedSetup).toHaveBeenCalledWith(
        1,
        referenceId,
      );
      expect(activities.resolveFailedSetup).toHaveBeenCalledTimes(13);
      expect((await handle.query(getOrderStateQuery)).status).toBe("Failed");
      expect(activities.cancelPayment).not.toHaveBeenCalled();
      await Worker.runReplayHistory(
        { workflowBundle },
        await handle.fetchHistory(),
      );
      await emailFor(handle.workflowId).result();
      expect(activities.sendOrderEmail).toHaveBeenCalledWith(referenceId);
      const retry = await startOrder();
      await retry.signal(
        paymentWebHookEventSignal,
        event("payment_intent.succeeded"),
      );
      await retry.result();
      expect((await retry.query(getOrderStateQuery)).status).toBe("Confirmed");
    });
  }, 60_000);

  it("lets the customer retry a decline and confirms the order", async () => {
    await withWorker(async () => {
      const handle = await startOrder();
      await untilPaymentStarted(referenceOf(handle.workflowId));
      await handle.signal(paymentWebHookEventSignal, declined("ch_1"));
      await handle.signal(paymentWebHookEventSignal, declined("ch_1"));
      await expectRetryableDecline(handle);
      await handle.signal(
        paymentWebHookEventSignal,
        event("payment_intent.succeeded"),
      );
      await handle.result();
      expect(activities.reportPaymentConfirmed).toHaveBeenCalled();
      expect(activities.cancelPayment).not.toHaveBeenCalled();
      expect((await handle.query(getOrderStateQuery)).status).toBe("Confirmed");

      await replayBoth(handle.workflowId);
    });
  }, 60_000);

  it("ends the order on a terminal decline, cancelling the intent", async () => {
    await withWorker(async () => {
      const handle = await startOrder();
      await untilPaymentStarted(referenceOf(handle.workflowId));
      await handle.signal(paymentWebHookEventSignal, declined("ch_1", false));
      // Late events, after the payment process may already have closed
      await handle.signal(
        paymentWebHookEventSignal,
        event("payment_intent.canceled"),
      );
      await handle.signal(paymentWebHookEventSignal, declined("ch_1", false));
      await expect(handle.result()).rejects.toThrow();
      expect(activities.cancelPayment).toHaveBeenCalledTimes(1);
      expect(activities.reportPaymentFailed).toHaveBeenCalledTimes(1);
      await emailFor(handle.workflowId).result();
      expect(activities.sendOrderEmail).toHaveBeenCalledTimes(1);
      expect(await handle.query(getOrderStateQuery)).toMatchObject({
        status: "Failed",
        paymentFailure: { reason: "declined", attempts: 1, retryable: false },
      });
      expect(activities.reportPaymentConfirmed).not.toHaveBeenCalled();
      await Worker.runReplayHistory(
        { workflowBundle },
        await handle.fetchHistory(),
      );
    });
  }, 60_000);

  it("confirms the order when the intent got paid while closing", async () => {
    activities.cancelPayment.mockImplementation(async () => "paid");
    await withWorker(async () => {
      const handle = await startOrder();
      await untilPaymentStarted(referenceOf(handle.workflowId));
      await handle.signal(paymentWebHookEventSignal, declined("ch_1", false));
      await handle.result();
      expect(activities.reportPaymentConfirmed).toHaveBeenCalled();
    });
  }, 60_000);

  it("keeps a webhook that arrives before the payment process starts", async () => {
    await withWorker(async () => {
      const handle = await startOrder({
        beforeCreating: [event("payment_intent.succeeded")],
      });
      await handle.result();
      expect(activities.reportPaymentConfirmed).toHaveBeenCalled();
    });
  }, 60_000);

  it("cancels the intent when the time runs out after declines", async () => {
    await withWorker(async () => {
      const handle = await startOrder();
      await untilPaymentStarted(referenceOf(handle.workflowId));
      await handle.signal(paymentWebHookEventSignal, declined("ch_1"));
      await expectRetryableDecline(handle);
      expect(activities.cancelPayment).not.toHaveBeenCalled();

      await env.sleep(PROCESS_PAYMENT_TIMEOUT);
      await expect(handle.result()).rejects.toBeInstanceOf(WorkflowFailedError);
      expect(activities.cancelPayment).toHaveBeenCalledTimes(1);
      expect(activities.cancelPayment).toHaveBeenCalledWith(
        referenceOf(handle.workflowId),
      );
      expect(activities.reportPaymentFailed).toHaveBeenCalledWith(1, "Failed");
      expect((await handle.query(getOrderStateQuery)).status).toBe("Failed");
    });
  }, 60_000);

  it("ends the order after the last allowed attempt", async () => {
    await withWorker(async () => {
      const handle = await startOrder();
      await untilPaymentStarted(referenceOf(handle.workflowId));
      for (const attempt of ["ch_1", "ch_2", "ch_3", "ch_4", "ch_5"]) {
        await handle.signal(paymentWebHookEventSignal, declined(attempt));
      }
      await expect(handle.result()).rejects.toThrow();
      expect(activities.cancelPayment).toHaveBeenCalledTimes(1);
    });
  }, 60_000);

  it("cancels on request after a decline", async () => {
    await withWorker(async () => {
      const handle = await startOrder();
      await untilPaymentStarted(referenceOf(handle.workflowId));
      await handle.signal(paymentWebHookEventSignal, declined("ch_1"));
      await handle.signal(cancelWorkflowSignal);
      await expect(handle.result()).rejects.toThrow();
      expect(activities.cancelPayment).toHaveBeenCalledTimes(1);
      expect((await handle.query(getOrderStateQuery)).status).toBe("Cancelled");
      expect(activities.reportPaymentFailed).toHaveBeenCalledWith(
        1,
        "Cancelled",
      );
    });
  }, 60_000);

  it("cancels at once after a failure while the payment was processing", async () => {
    let answer: (outcome: string) => void = () => undefined;
    activities.cancelPayment
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      )
      .mockImplementationOnce(async () => "cancelled");
    await withWorker(async () => {
      const handle = await startOrder();
      await untilPaymentStarted(referenceOf(handle.workflowId));
      await handle.signal(cancelWorkflowSignal);
      for (
        let i = 0;
        i < 50 && activities.cancelPayment.mock.calls.length === 0;
        i++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await handle.signal(paymentWebHookEventSignal, declined("ch_1"));
      answer("processing");
      await expect(handle.result()).rejects.toThrow();
      expect(activities.cancelPayment).toHaveBeenCalledTimes(2);
      expect(activities.reportPaymentFailed).toHaveBeenCalledWith(
        1,
        "Cancelled",
      );
      await replayBoth(handle.workflowId);
    });
  }, 60_000);

  it("rejects an order whose products can't be sold, without retrying", async () => {
    activities.createOrder.mockImplementationOnce(async () => {
      throw ApplicationFailure.nonRetryable(
        "These products aren't available: 8",
        PRODUCT_UNAVAILABLE,
        { productIds: [8] },
      );
    });
    await withWorker(async () => {
      const referenceId = `ref-${++nextId}`;
      const handle = await env.client.workflow.start(createOrder, {
        taskQueue,
        workflowId: `order-${referenceId}`,
        args: [{ user: { id: 1 }, order: { referenceId, items: [] } } as never],
      });

      const update = await handle.executeUpdate(createOrderUpdate).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(update).toBeInstanceOf(Error);
      expect((update as Error).cause).toMatchObject({
        type: PRODUCT_UNAVAILABLE,
      });

      // The workflow closes right away instead of waiting for the order timeout
      const result = await handle.result().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(result).toBeInstanceOf(WorkflowFailedError);
      expect((result as WorkflowFailedError).cause).toMatchObject({
        type: PRODUCT_UNAVAILABLE,
      });
      expect(activities.createOrder).toHaveBeenCalledTimes(1);
      expect((await handle.query(getOrderStateQuery)).status).toBe("Failed");

      expect(activities.sendOrderEmail).not.toHaveBeenCalled();
      const history = await handle.fetchHistory();
      await Worker.runReplayHistory({ workflowBundle }, history);
    });
  }, 60_000);
});
