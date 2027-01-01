import { createMock } from "@golevelup/ts-jest";
import type { ExecutionContext } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { JwtAuthGuard } from "@projectx/core";
import { PrismaService } from "@projectx/db";
import { AppService } from "../app.service";
import { OrderService } from "./order.service";
import { OrderAdminController } from "./order-admin.controller";
import { RefundService } from "./refund.service";

describe("OrderAdminController", () => {
  let module: TestingModule;
  let controller: OrderAdminController;
  let service: OrderService;
  let app: AppService;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      controllers: [OrderAdminController],
      providers: [
        { provide: AppService, useValue: createMock<AppService>() },
        { provide: PrismaService, useValue: createMock<PrismaService>() },
        { provide: RefundService, useValue: createMock<RefundService>() },
        { provide: OrderService, useValue: createMock<OrderService>() },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(ctx: ExecutionContext) {
          ctx.switchToHttp().getRequest().user = { id: 1 };
          return true;
        },
      })
      .compile();

    controller = module.get<OrderAdminController>(OrderAdminController);
    service = module.get(OrderService);
    app = module.get(AppService);
  });

  it("should be defined", () => {
    expect(controller).toBeDefined();
    expect(service).toBeDefined();
  });

  it("checks current membership before showing the admin link", async () => {
    const { default: request } = await import("supertest");
    const lookup = jest
      .fn()
      .mockResolvedValueOnce({ userId: 1 })
      .mockResolvedValueOnce(null);
    module.get(PrismaService).userRole.findFirst = lookup;
    const server = module.createNestApplication();
    await server.init();
    try {
      const access = () =>
        request(server.getHttpServer()).head("/orders/admin/access");
      await access().expect("Cache-Control", "private, no-store").expect(204);
      await access().expect(403);
      expect(lookup).toHaveBeenCalledTimes(2);
    } finally {
      await server.close();
    }
  });

  describe("getStats", () => {
    it("should return admin dashboard statistics", async () => {
      const mockStats = {
        totalRevenue: 10000,
        averageOrderValue: 50,
        pendingOrders: 10,
        pendingPercentage: 20,
        completedOrders: 40,
        totalCustomers: 100,
        conversionRate: 80,
        avgDeliveryTime: 24,
      };

      jest.spyOn(service, "getAdminStats").mockResolvedValue(mockStats);

      const result = await controller.getStats();

      expect(result).toEqual(mockStats);
      expect(service.getAdminStats).toHaveBeenCalled();
    });
  });

  describe("getOrderList", () => {
    it("should return paginated list of orders", async () => {
      const mockResponse = {
        orders: [
          {
            id: 1,
            referenceId: "ref-123",
            customerName: "John Doe",
            customerEmail: "john@example.com",
            type: "Standard",
            status: "Pending",
            amount: 100,
            date: new Date(),
          },
        ],
        total: 1,
        page: 1,
        limit: 10,
      };

      jest.spyOn(service, "getAdminOrderList").mockResolvedValue(mockResponse);

      const query = { page: 1, limit: 10 };
      const result = await controller.getOrderList(query);

      expect(result).toEqual(mockResponse);
      expect(service.getAdminOrderList).toHaveBeenCalledWith(query);
    });

    it("should handle filtering by status", async () => {
      const mockResponse = {
        orders: [],
        total: 0,
        page: 1,
        limit: 10,
      };

      jest.spyOn(service, "getAdminOrderList").mockResolvedValue(mockResponse);

      const query = { status: "Pending", page: 1, limit: 10 };
      const result = await controller.getOrderList(query);

      expect(result).toEqual(mockResponse);
      expect(service.getAdminOrderList).toHaveBeenCalledWith(query);
    });
  });

  describe("getOrderCounts", () => {
    it("should return order counts by status", async () => {
      const mockCounts = {
        total: 100,
        pending: 20,
        inProduction: 30,
        completed: 50,
      };

      jest.spyOn(service, "getAdminOrderCounts").mockResolvedValue(mockCounts);

      const result = await controller.getOrderCounts();

      expect(result).toEqual(mockCounts);
      expect(service.getAdminOrderCounts).toHaveBeenCalled();
    });
  });

  it("closes a paymentless order even if its workflow already ended", async () => {
    jest.spyOn(service, "getPendingOrder").mockResolvedValue({
      status: "Pending",
      referenceId: "ref-1",
      userId: 8,
      payment: null,
    });
    const close = jest
      .spyOn(service, "closeUnattachedOrder")
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await expect(controller.cancelOrder(2)).resolves.toEqual({
      message: "Order cancelled",
    });
    expect(close).toHaveBeenCalledWith(8, "ref-1", "Cancelled");
    // If the setup activity won the race, the admin has to refresh before cancelling.
    await expect(controller.cancelOrder(2)).rejects.toThrow("Order changed");
    expect(app.cancelOrder).not.toHaveBeenCalled();
    expect(app.notifyCancelledOrder).toHaveBeenCalledTimes(1);
    expect(app.notifyCancelledOrder).toHaveBeenCalledWith("ref-1");
  });

  it("sends cancellation to the workflow of the persisted buyer", async () => {
    jest.spyOn(service, "getPendingOrder").mockResolvedValue({
      status: "Pending",
      referenceId: "ref-1",
      userId: 8,
      payment: { status: "Pending" },
    });
    const result = await controller.cancelOrder(2);
    expect(service.getPendingOrder).toHaveBeenCalledWith(2);
    expect(app.cancelOrder).toHaveBeenCalledWith({ id: 8 }, "ref-1");
    expect(result.message).toEqual("Cancellation requested");
  });

  it("records a repayment as the signed-in administrator", async () => {
    const { default: request } = await import("supertest");
    module.get(PrismaService).userRole.findFirst = jest
      .fn()
      .mockResolvedValue({ userId: 1 });
    const refunds = module.get(RefundService);
    const record = jest
      .spyOn(refunds, "recordRepayment")
      .mockResolvedValue({ status: "Repaid" });
    const server = module.createNestApplication();
    await server.init();
    try {
      await request(server.getHttpServer())
        .post("/orders/admin/8/refund/repaid")
        .expect(200, { status: "Repaid" });
      expect(record).toHaveBeenCalledWith(8, 1);
    } finally {
      await server.close();
    }
  });
});
