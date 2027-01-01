import {
  type ExecutionContext,
  type INestApplication,
  ValidationPipe,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { JwtAuthGuard, setupAppSecurity } from "@projectx/core";
import { OrderRepositoryService } from "@projectx/db";
import { StripeService } from "@projectx/payment";
import { ClientService } from "@proyecto26/temporal-workflows";
import request from "supertest";
import { AppController } from "./app.controller";
import { AppService } from "./app.service";
import { OrderService } from "./order/order.service";
import { RefundService } from "./order/refund.service";

describe("checkout HTTP boundary", () => {
  const origin = "https://qa.example.com";
  const referenceId = "123e4567-e89b-12d3-a456-426614174000";
  const order = {
    referenceId,
    items: [{ productId: 117, quantity: 1 }],
    shippingAddress: {
      name: "Alex Rivera",
      address: "17 Market Street",
      city: "Oakland",
      region: "CA",
      postalCode: "94607",
      country: "United States",
    },
  };
  const update = jest.fn();
  const catalog = jest.fn();
  const config: Record<string, unknown> = {
    "app.allowedOrigins": [origin],
    "app.trustedVisitorProxies": ["localhost"],
    "app.environment": "production",
    "temporal.taskQueue": "orders",
  };
  let app: INestApplication;
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => config[key] },
        },
        { provide: RefundService, useValue: {} },
        { provide: OrderService, useValue: {} },
        { provide: StripeService, useValue: {} },
        {
          provide: OrderRepositoryService,
          useValue: { findUnavailableProductIds: catalog },
        },
        {
          provide: ClientService,
          useValue: {
            client: { workflow: { executeUpdateWithStart: update } },
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(ctx: ExecutionContext) {
          ctx.switchToHttp().getRequest().user = {
            id: 1,
            email: "buyer@example.com",
          };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setupAppSecurity(app);
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });
  beforeEach(() => {
    config["payment.stripeSecretKey"] = "sk_test_fixture";
    catalog.mockReset().mockResolvedValue([]);
    update
      .mockReset()
      .mockResolvedValue({ orderId: 17, referenceId, clientSecret: "fixture" });
  });
  afterAll(() => app.close());
  const post = () =>
    request(app.getHttpServer()).post("/").set("Origin", origin);
  it("counts checkout requests per visitor behind a trusted proxy", async () => {
    const checkout = (ip: string) =>
      post().set("X-ProjectX-Visitor", ip).send(order).expect(201);
    await checkout("192.0.2.1").expect("X-RateLimit-Remaining", "999");
    await checkout("192.0.2.1").expect("X-RateLimit-Remaining", "998");
    await checkout("192.0.2.2").expect("X-RateLimit-Remaining", "999");
  });
  it("allows only the exact browser origin and still accepts server requests", async () => {
    const server = request(app.getHttpServer());
    await server.options("/").expect(204);
    await server
      .options("/")
      .set("Origin", origin)
      .expect(204)
      .expect("Access-Control-Allow-Origin", origin);
    await server
      .post("/")
      .set("Origin", `${origin}.invalid`)
      .send(order)
      .expect(403);
    expect(catalog).not.toHaveBeenCalled();
    await post().send(order).expect(201);
    expect(update).toHaveBeenCalledTimes(1);
  });
  it.each(
    Object.keys(order.shippingAddress),
  )("requires %s before checkout", async (field) => {
    for (const value of [undefined, "  ", 123, "x".repeat(121), "a\nb"]) {
      await post()
        .send({
          ...order,
          shippingAddress: { ...order.shippingAddress, [field]: value },
        })
        .expect(400);
    }
    expect(catalog).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("requires a complete address and keeps the shipping fee on the server", async () => {
    for (const shippingAddress of [undefined, "", [], {}]) {
      await post()
        .send({ ...order, shippingAddress })
        .expect(400);
    }
    await post()
      .send({ ...order, shippingCost: 0 })
      .expect(400);
    expect(update).not.toHaveBeenCalled();
  });

  it("rejects malformed input before checking inventory", async () => {
    await post()
      .send({ ...order, items: [{ quantity: 1 }] })
      .expect(400);
    expect(catalog).not.toHaveBeenCalled();
  });
  it("does not start a workflow if the catalog fails or payments are disabled", async () => {
    catalog.mockRejectedValueOnce(new Error("database unavailable"));
    await post().send(order).expect(503);
    config["payment.stripeSecretKey"] = "sk_test_disabled";
    await post().send(order).expect(503);
    expect(update).not.toHaveBeenCalled();
  });
});
