import { Inject, Injectable } from "@nestjs/common";
import { type OrderWorkflowData, PRODUCT_UNAVAILABLE } from "@projectx/core";
import { type OrderStatus, ProductUnavailableError } from "@projectx/models";
import { activityInfo } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { OrderService } from "../order/order.service";
import { OrderEmailService } from "./order-email.service";

@Injectable()
export class ActivitiesService {
  constructor(
    @Inject(OrderService) public readonly orderService: OrderService,
    @Inject(OrderEmailService) private readonly delivery: OrderEmailService,
  ) {}

  async sendOrderEmail(referenceId: string) {
    await this.delivery.send(referenceId);
  }

  async sendRefundEmail(referenceId: string, refundId: string) {
    await this.delivery.sendRefund(referenceId, refundId);
  }

  async createOrder(data: OrderWorkflowData) {
    try {
      // Use the first schedule time, not the start of this particular retry.
      const { scheduledTimestampMs, scheduleToCloseTimeoutMs } = activityInfo();
      return await this.orderService.createOrder(
        data,
        scheduleToCloseTimeoutMs > 0
          ? scheduledTimestampMs + scheduleToCloseTimeoutMs
          : undefined,
      );
    } catch (error) {
      // Retrying can't make a discontinued product available again
      if (error instanceof ProductUnavailableError) {
        throw ApplicationFailure.nonRetryable(
          error.message,
          PRODUCT_UNAVAILABLE,
          { productIds: error.productIds },
        );
      }
      throw error;
    }
  }

  async resolveFailedSetup(userId: number, referenceId: string) {
    return this.orderService.resolveFailedSetup(userId, referenceId);
  }

  async cancelPayment(referenceId: string) {
    return this.orderService.cancelPayment(referenceId);
  }

  async reportPaymentFailed(
    orderId: number,
    status?: OrderStatus.Failed | OrderStatus.Cancelled,
  ) {
    return this.orderService.reportPaymentFailed(orderId, status);
  }

  async reportPaymentConfirmed(orderId: number) {
    return this.orderService.reportPaymentConfirmed(orderId);
  }
}
