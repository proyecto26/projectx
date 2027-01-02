import { createMock } from "@golevelup/ts-jest";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  OrderRepositoryService,
  PaymentRepositoryService,
  PrismaService,
} from "@projectx/db";
import { OrderStatus } from "@projectx/models";
import { StripeService } from "@projectx/payment";

import { OrderService } from "./order.service";

describe("OrderService", () => {
  let service: OrderService;
  let moduleRef: TestingModule;
  let _orderRepositoryService: OrderRepositoryService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrderService,
        {
          provide: ConfigService,
          useValue: new ConfigService({ app: { shippingCost: 10 } }),
        },
        {
          provide: OrderRepositoryService,
          useValue: createMock<OrderRepositoryService>(),
        },
        {
          provide: PaymentRepositoryService,
          useValue: createMock<PaymentRepositoryService>(),
        },
        {
          provide: StripeService,
          useValue: createMock<StripeService>(),
        },
        {
          provide: PrismaService,
          useValue: createMock<PrismaService>(),
        },
        { provide: Logger, useValue: createMock<Logger>() },
      ],
    }).compile();

    moduleRef = module;
    service = module.get<OrderService>(OrderService);
    _orderRepositoryService = module.get<OrderRepositoryService>(
      OrderRepositoryService,
    );
  });

  it("keeps all-time stats separate and fills missing UTC sales days", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2027-01-02T00:01:00Z"));
    try {
      const prisma = moduleRef.get(PrismaService);
      prisma.$queryRaw = jest.fn().mockResolvedValue([
        { summary: 0, day: "2027-01-01", revenue: 24, paid: 1 },
        {
          summary: 1,
          day: null,
          revenue: 80,
          average: 40,
          total: 4,
          pending: 1,
          confirmed: 1,
          shipped: 0,
          delivered: 2,
          cancelled: 0,
          failed: 0,
          customers: 3,
          deliveryHours: 12,
        },
      ]);
      const stats = await service.getAdminStats();
      expect(stats).toMatchObject({
        totalRevenue: 80,
        averageOrderValue: 40,
        totalCustomers: 3,
        pendingPercentage: 25,
        conversionRate: 50,
        orderCounts: { Delivered: 2 },
      });
      expect(stats.dailySales).toHaveLength(30);
      expect(stats.dailySales[0]?.day).toBe("2026-12-04");
      expect(stats.dailySales.slice(-2)).toEqual([
        { day: "2027-01-01", revenue: 24, paidOrders: 1 },
        { day: "2027-01-02", revenue: 0, paidOrders: 0 },
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("should be defined", () => {
    expect(service).toBeDefined();
  });

  it("uses the price paid even after the catalog changes", async () => {
    jest.spyOn(_orderRepositoryService, "getOrderById").mockResolvedValue({
      userId: 19,
      items: [
        { quantity: 2, priceAtPurchase: 22, product: { estimatedPrice: 30 } },
      ],
    } as Awaited<ReturnType<OrderRepositoryService["getOrderById"]>>);
    await expect(service.getOrderSummaryById(1, 19)).resolves.toMatchObject({
      subtotal: 44,
    });
    await expect(service.getOrderSummaryById(1, 20)).rejects.toThrow(
      "Order not found",
    );
  });

  it("restricts the history and its cursor to the authenticated buyer", async () => {
    const findMany = jest
      .spyOn(moduleRef.get<PrismaService>(PrismaService).order, "findMany")
      .mockResolvedValue([]);
    await expect(service.getBuyerHistory(42, 100)).resolves.toMatchObject({
      orders: [],
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 42, id: { lt: 100 } },
        take: 21,
        orderBy: { id: "desc" },
      }),
    );
  });

  describe("cancelPayment", () => {
    const stripeOf = () => module_get<StripeService>(StripeService);
    const module_get = <T>(token: new (...args: never[]) => T) =>
      moduleRef.get<T>(token);
    const withOrder = (transactionId?: string) =>
      jest
        .spyOn(
          module_get<OrderRepositoryService>(OrderRepositoryService),
          "getOrderByReferenceId",
        )
        .mockResolvedValue({ payment: { transactionId } } as never);
    const intentsSay = (...statuses: string[]) => {
      const spy = jest.spyOn(stripeOf(), "getPaymentIntent");
      for (const status of statuses) {
        spy.mockResolvedValueOnce({ status } as never);
      }
    };

    it.each([
      ["succeeded", "paid"],
      ["processing", "processing"],
      ["canceled", "cancelled"],
    ])("doesn't cancel an intent that is %s", async (status, outcome) => {
      withOrder("pi");
      intentsSay(status);
      const cancel = jest.spyOn(stripeOf(), "cancelPaymentIntent");
      await expect(service.cancelPayment("ref")).resolves.toBe(outcome);
      expect(cancel).not.toHaveBeenCalled();
    });

    it("cancels an intent that can still be paid", async () => {
      withOrder("pi");
      intentsSay("requires_payment_method");
      const cancel = jest
        .spyOn(stripeOf(), "cancelPaymentIntent")
        .mockResolvedValue({} as never);
      await expect(service.cancelPayment("ref")).resolves.toBe("cancelled");
      expect(cancel).toHaveBeenCalledWith("pi");
    });

    it("reports a payment that arrived while cancelling", async () => {
      withOrder("pi");
      intentsSay("requires_payment_method", "succeeded");
      jest
        .spyOn(stripeOf(), "cancelPaymentIntent")
        .mockRejectedValue(new Error("Already succeeded"));
      await expect(service.cancelPayment("ref")).resolves.toBe("paid");
    });

    it("lets the activity retry other failures", async () => {
      withOrder("pi");
      intentsSay("requires_payment_method", "requires_payment_method");
      jest
        .spyOn(stripeOf(), "cancelPaymentIntent")
        .mockRejectedValue(new Error("Network"));
      await expect(service.cancelPayment("ref")).rejects.toThrow("Network");
    });

    it("has nothing to cancel without a payment", async () => {
      withOrder(undefined);
      await expect(service.cancelPayment("ref")).resolves.toBe("cancelled");
    });
  });

  describe("createOrder", () => {
    it("should call createOrder method of OrderRepositoryService correctly", async () => {
      // Add a test case here if needed, or fix the existing one
    });
  });

  it("cannot confirm payments through the fulfillment endpoint", async () => {
    await expect(
      service.updateOrderStatus(1, OrderStatus.Confirmed),
    ).rejects.toThrow("Invalid fulfillment status");
  });
  it("rejects stale shipping changes in the write condition", async () => {
    const prisma = moduleRef.get(PrismaService);
    const write = jest.fn().mockResolvedValue({ count: 0 });
    prisma.order.updateMany = write;
    prisma.order.findUnique = jest.fn().mockResolvedValue({ id: 1 });
    await expect(
      service.updateOrderStatus(1, OrderStatus.Shipped),
    ).rejects.toThrow("not eligible");
    expect(write).toHaveBeenCalledWith({
      where: {
        id: 1,
        status: "Confirmed",
        refundRequestId: null,
        refundId: null,
        payment: { status: "Completed" },
      },
      data: { status: "Shipped" },
    });
  });
  it("uses the purchase price even when the catalog changes", async () => {
    const prisma = moduleRef.get(PrismaService);
    prisma.order.findUnique = jest.fn().mockResolvedValue({
      id: 1,
      items: [
        { priceAtPurchase: 10, quantity: 2, product: { estimatedPrice: 17 } },
      ],
      user: { email: "buyer@example.invalid" },
    });
    const detail = await service.getAdminOrderDetail(1);
    expect(detail.subtotal).toBe(20);
    expect(detail.items).toMatchObject([{ price: 10 }]);
  });
});
