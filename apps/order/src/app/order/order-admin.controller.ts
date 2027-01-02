import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Head,
  Header,
  HttpCode,
  Logger,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "@projectx/core";
import { OrderStatus } from "@projectx/models";
import { AppService } from "../app.service";
import { AdminGuard } from "./admin.guard";
import {
  AdminOrderCountsDto,
  AdminOrderDetailDto,
  AdminOrderListQueryDto,
  AdminOrderListResponseDto,
  AdminStatsDto,
  UpdateOrderStatusDto,
} from "./dto";
import { OrderService } from "./order.service";
import { RefundService } from "./refund.service";

@ApiTags("orders/admin")
@Controller("orders/admin")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
export class OrderAdminController {
  private readonly logger = new Logger(OrderAdminController.name);

  constructor(
    private readonly orderService: OrderService,
    private readonly appService: AppService,
    private readonly refunds: RefundService,
  ) {}

  @Head("access")
  @HttpCode(204)
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary: "Check whether the current user can open the dashboard",
  })
  @ApiResponse({ status: 204, description: "Admin access granted" })
  checkAccess(): void {}

  @Get("stats")
  @ApiOperation({ summary: "Get dashboard statistics for admin" })
  @ApiResponse({
    status: 200,
    description: "Returns admin dashboard statistics",
    type: AdminStatsDto,
  })
  async getStats(): Promise<AdminStatsDto> {
    return this.orderService.getAdminStats();
  }

  @Get("list")
  @ApiOperation({ summary: "Get paginated list of orders with filtering" })
  @ApiResponse({
    status: 200,
    description: "Returns paginated list of orders",
    type: AdminOrderListResponseDto,
  })
  async getOrderList(
    @Query() query: AdminOrderListQueryDto,
  ): Promise<AdminOrderListResponseDto> {
    return this.orderService.getAdminOrderList(query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Get order counts by status" })
  @ApiResponse({
    status: 200,
    description: "Returns order counts by status",
    type: AdminOrderCountsDto,
  })
  async getOrderCounts(): Promise<AdminOrderCountsDto> {
    return this.orderService.getAdminOrderCounts();
  }

  @Get(":id")
  @ApiOperation({ summary: "Get order details by ID" })
  @ApiParam({ name: "id", description: "Order ID", type: Number })
  @ApiResponse({
    status: 200,
    description: "Returns full order details",
    type: AdminOrderDetailDto,
  })
  @ApiResponse({ status: 404, description: "Order not found" })
  async getOrderDetail(
    @Param("id", ParseIntPipe) id: number,
  ): Promise<AdminOrderDetailDto> {
    return this.orderService.getAdminOrderDetail(id);
  }

  @Patch(":id/status")
  @ApiOperation({ summary: "Update order status" })
  @ApiParam({ name: "id", description: "Order ID", type: Number })
  @ApiResponse({
    status: 200,
    description: "Order status updated successfully",
    type: AdminOrderDetailDto,
  })
  @ApiResponse({ status: 404, description: "Order not found" })
  async updateOrderStatus(
    @Param("id", ParseIntPipe) id: number,
    @Body() updateStatusDto: UpdateOrderStatusDto,
  ): Promise<AdminOrderDetailDto> {
    return this.orderService.updateOrderStatus(id, updateStatusDto.status);
  }

  @Post(":id/refund")
  @HttpCode(200)
  @ApiOperation({ summary: "Refund an entire paid order before shipment" })
  async refundOrder(@Param("id", ParseIntPipe) id: number) {
    return this.refund(id);
  }

  @Post(":id/refund/check")
  @HttpCode(200)
  @ApiOperation({ summary: "Reconcile a previously requested refund" })
  async checkRefund(@Param("id", ParseIntPipe) id: number) {
    return this.refund(id, "resume");
  }

  @Post(":id/cancel")
  @HttpCode(202)
  @ApiOperation({ summary: "Cancel an order" })
  @ApiParam({ name: "id", description: "Order ID", type: Number })
  @ApiResponse({
    status: 202,
    description: "Cancellation requested",
    schema: {
      type: "object",
      properties: {
        message: { type: "string", example: "Cancellation requested" },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: "Only pending orders can be cancelled",
  })
  @ApiResponse({ status: 404, description: "Order not found" })
  async cancelOrder(
    @Param("id", ParseIntPipe) id: number,
  ): Promise<{ message: string }> {
    const order = await this.orderService.getPendingOrder(id);
    if (!order.payment) {
      const closed = await this.orderService.closeUnattachedOrder(
        order.userId,
        order.referenceId,
        OrderStatus.Cancelled,
      );
      if (!closed)
        throw new BadRequestException("Order changed, please refresh");
      await this.appService.notifyCancelledOrder(order.referenceId);
      return { message: "Order cancelled" };
    }
    // The payment workflow resolves races with Stripe before persisting a final state.
    await this.appService.cancelOrder({ id: order.userId }, order.referenceId);
    return { message: "Cancellation requested" };
  }

  private async refund(id: number, mode?: "resume") {
    const result = await this.refunds.request(id, mode);
    // The refund is done. Stripe's events start the email if this can't.
    await this.appService
      .notifyRefundedOrder({ orderId: id })
      .catch(() => this.logger.warn("Refund email was not started"));
    return result;
  }
}
