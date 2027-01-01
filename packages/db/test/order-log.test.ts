import { Logger } from "@nestjs/common";
import type { CreateOrderDto } from "@projectx/models";
import { expect, it, vi } from "vitest";
import { OrderRepositoryService } from "../src/lib/order/order-repository.service";
import type { PrismaService } from "../src/lib/prisma.service";

it("logs an order without the buyer's name or address", async () => {
  const verbose = vi
    .spyOn(Logger.prototype, "verbose")
    .mockImplementation(() => undefined);
  const prisma = {
    $transaction: vi.fn().mockRejectedValue(new Error("Database offline")),
  } as unknown as PrismaService;
  const order = {
    referenceId: "order-reference",
    shippingAddress: "Ada Buyer, 12 Garden Street",
    billingAddress: "Ada Buyer, 12 Garden Street",
    items: [{ productId: 3, quantity: 2 }],
  } as CreateOrderDto;

  await expect(
    new OrderRepositoryService(prisma).createOrder(7, order),
  ).rejects.toThrow("Database offline");

  const logged = JSON.stringify(verbose.mock.calls);
  expect(logged).toContain("createOrder(7)");
  expect(logged).toContain("order-reference");
  expect(logged).not.toMatch(/Ada|Garden/);
});
