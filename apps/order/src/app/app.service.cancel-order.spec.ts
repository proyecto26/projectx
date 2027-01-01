import { createMock } from "@golevelup/ts-jest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { cancelWorkflowSignal } from "@projectx/core";
import type { OrderRepositoryService } from "@projectx/db";
import type { StripeService } from "@projectx/payment";
import type { ClientService } from "@proyecto26/temporal-workflows";
import { WorkflowNotFoundError } from "@temporalio/client";
import { AppService } from "./app.service";
import type { RefundService } from "./order/refund.service";

function setup() {
  const start = jest.fn();
  const signal = jest.fn().mockResolvedValue(undefined);
  const describe = jest
    .fn()
    .mockResolvedValue({ searchAttributes: { UserId: [1] } });
  const service = new AppService(
    new ConfigService({ temporal: { taskQueue: "orders" } }),
    {
      client: { workflow: { start, getHandle: () => ({ describe, signal }) } },
    } as unknown as ClientService,
    createMock<StripeService>(),
    createMock<OrderRepositoryService>(),
    createMock<RefundService>(),
  );
  return {
    start,
    notify: () => service.notifyCancelledOrder("ref"),
    cancel: () => service.cancelOrder({ id: 1 }, "ref"),
    describe,
    signal,
  };
}

describe("AppService.cancelOrder", () => {
  it("keeps an admin cancellation final if notification scheduling fails", async () => {
    const { start, notify } = setup();
    start.mockRejectedValueOnce(new Error("Unavailable"));
    await expect(notify()).resolves.toBeUndefined();
    expect(start).toHaveBeenCalledWith(expect.any(Function), {
      args: ["ref"],
      taskQueue: "orders",
      workflowId: "order-email-ref",
      workflowIdReusePolicy: "REJECT_DUPLICATE",
    });
  });

  it("returns 400 if the workflow closes after the ownership check", async () => {
    const { cancel, signal } = setup();
    signal.mockRejectedValueOnce(
      new WorkflowNotFoundError("closed", "order-ref", undefined),
    );
    await expect(cancel()).rejects.toBeInstanceOf(BadRequestException);
    expect(signal).toHaveBeenCalledTimes(1);
  });

  it("does not mask an unrelated Temporal failure", async () => {
    const { cancel, signal } = setup();
    const failure = new Error("Temporal unavailable");
    signal.mockRejectedValueOnce(failure);
    await expect(cancel()).rejects.toBe(failure);
  });

  it("keeps missing and unowned workflows indistinguishable", async () => {
    const { cancel, describe, signal } = setup();
    describe.mockRejectedValueOnce(
      new WorkflowNotFoundError("missing", "order-ref", undefined),
    );
    await expect(cancel()).rejects.toBeInstanceOf(NotFoundException);
    describe.mockResolvedValueOnce({ searchAttributes: { UserId: [2] } });
    await expect(cancel()).rejects.toBeInstanceOf(NotFoundException);
    expect(signal).not.toHaveBeenCalled();
  });

  it("signals the owned workflow once", async () => {
    const { cancel, signal } = setup();
    await cancel();
    expect(signal).toHaveBeenCalledTimes(1);
    expect(signal).toHaveBeenCalledWith(cancelWorkflowSignal);
  });
});
