import { createMock } from "@golevelup/ts-jest";
import { PRODUCT_UNAVAILABLE } from "@projectx/core";
import { ProductUnavailableError } from "@projectx/models";
import { ApplicationFailure } from "@temporalio/common";
import type { OrderService } from "../order/order.service";
import { ActivitiesService } from "./activities.service";
import type { OrderEmailService } from "./order-email.service";

jest.mock("@temporalio/activity", () => ({
  ...jest.requireActual("@temporalio/activity"),
  activityInfo: () => ({
    scheduledTimestampMs: 1000,
    scheduleToCloseTimeoutMs: 5000,
  }),
}));

const activitiesWith = (createOrder: jest.Mock) =>
  new ActivitiesService(
    { createOrder } as unknown as OrderService,
    createMock<OrderEmailService>(),
  );

describe("ActivitiesService.createOrder", () => {
  it("turns unavailable products into a failure that isn't retried", async () => {
    const activities = activitiesWith(
      jest.fn().mockRejectedValue(new ProductUnavailableError([8, 9])),
    );

    const error = await activities.createOrder({} as never).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(ApplicationFailure);
    expect(error).toMatchObject({
      type: PRODUCT_UNAVAILABLE,
      nonRetryable: true,
      details: [{ productIds: [8, 9] }],
    });
  });

  it("carries the original setup deadline into the database operation", async () => {
    const create = jest.fn();
    await activitiesWith(create).createOrder({} as never);
    expect(create).toHaveBeenCalledWith({}, 6000);
  });

  it("lets other errors be retried", async () => {
    const failure = new Error("Database busy");
    const activities = activitiesWith(jest.fn().mockRejectedValue(failure));

    await expect(activities.createOrder({} as never)).rejects.toBe(failure);
  });
});
