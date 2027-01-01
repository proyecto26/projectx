import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  CreateOrderDto,
  OrderDto,
  ProductUnavailableError,
} from "@projectx/models";
import { plainToInstance } from "class-transformer";
import {
  OrderStatus,
  Prisma,
  ProductStatus,
} from "../../../generated/prisma/client";
import { PrismaService } from "../prisma.service";

@Injectable()
export class OrderRepositoryService {
  private logger = new Logger(OrderRepositoryService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Returns the ids that can't be ordered: products that don't exist or
   * aren't available anymore.
   */
  async findUnavailableProductIds(productIds: number[]): Promise<number[]> {
    const available = await this.prisma.product.findMany({
      where: { id: { in: productIds }, status: ProductStatus.Available },
      select: { id: true },
    });
    const availableIds = new Set(available.map((product) => product.id));
    return [...new Set(productIds)].filter((id) => !availableIds.has(id));
  }

  // The row may not exist yet. Serialize insertion and cleanup by purchase
  // reference, even if the activity worker dies immediately after committing.
  private async lockReference(
    tx: Prisma.TransactionClient,
    referenceId: string,
  ) {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(
      hashtext('projectx:order'), hashtext(${referenceId})
    )`;
  }

  async createOrder(
    userId: number,
    createOrderDto: CreateOrderDto,
    deadline?: number,
  ) {
    // The input holds the buyer's name and address. Keep them out of the logs.
    this.logger.verbose(
      `createOrder(${userId}) - reference: ${createOrderDto.referenceId}, items: ${createOrderDto.items.length}`,
    );

    return this.prisma.$transaction(async (tx) => {
      if (deadline !== undefined) {
        await this.lockReference(tx, createOrderDto.referenceId);
        // If cleanup won, a delayed worker cannot insert after it returned.
        if (Date.now() >= deadline) throw new Error("Payment setup expired");
      }

      // Idempotent retries read the winner after the lock is granted.
      const existingOrder = await tx.order.findUnique({
        where: { referenceId: createOrderDto.referenceId },
        include: {
          items: {
            include: {
              product: true,
            },
          },
          payment: true,
        },
      });

      if (existingOrder) {
        this.logger.warn(
          `Order with referenceId ${createOrderDto.referenceId} already exists. Returning existing one.`,
        );
        // JSON.parse(JSON.stringify()) converts Prisma Decimal to string via toJSON()
        return plainToInstance(
          OrderDto,
          JSON.parse(JSON.stringify(existingOrder)),
          {
            excludeExtraneousValues: true,
          },
        );
      }

      const products = await tx.product.findMany({
        where: {
          id: { in: createOrderDto.items.map((item) => item.productId) },
        },
        select: {
          id: true,
          estimatedPrice: true,
          status: true,
        },
      });
      // Checked again here: a product can be discontinued after the cart was checked
      const unavailable = createOrderDto.items
        .map((item) => item.productId)
        .filter(
          (id) =>
            products.find((p) => p.id === id)?.status !==
            ProductStatus.Available,
        );
      if (unavailable.length > 0) {
        throw new ProductUnavailableError([...new Set(unavailable)]);
      }
      // Map of productId to price at purchase
      const pricesMap = {} as Record<number, number>;
      // Calculate total price using Prisma.Decimal
      const totalPrice = createOrderDto.items.reduce((acc, item) => {
        const product = products.find((p) => p.id === item.productId);
        if (!product) {
          throw new Error(`Product ${item.productId} not found`);
        }
        const estimatedPrice = product.estimatedPrice.toNumber();
        pricesMap[item.productId] = estimatedPrice;
        return acc + estimatedPrice * item.quantity;
      }, 0);

      const order = await tx.order.create({
        data: {
          userId,
          referenceId: createOrderDto.referenceId,
          totalPrice: new Prisma.Decimal(
            totalPrice +
              (createOrderDto.shippingCost || 0) +
              (createOrderDto.taxAmount || 0),
          ),
          taxAmount: new Prisma.Decimal(createOrderDto.taxAmount || 0),
          shippingCost: new Prisma.Decimal(createOrderDto.shippingCost || 0),
          status: OrderStatus.Pending,
          shippingAddress: createOrderDto.shippingAddress,
          items: {
            create: createOrderDto.items.map((item) => {
              const price = pricesMap[item.productId];
              if (!price) {
                throw new Error(
                  `Price not found for product ID ${item.productId}`,
                );
              }
              return {
                product: {
                  connect: { id: item.productId },
                },
                quantity: item.quantity,
                priceAtPurchase: price,
              };
            }),
          },
        },
        include: {
          items: true,
        },
      });

      // JSON.parse(JSON.stringify()) converts Prisma Decimal to string via toJSON()
      return plainToInstance(OrderDto, JSON.parse(JSON.stringify(order)), {
        excludeExtraneousValues: true,
      });
    });
  }

  // Read payment membership after acquiring the parent lock. A concurrent
  // attachment may have committed while this transaction waited for it.
  async closeUnattachedOrder(
    userId: number,
    referenceId: string,
    status: "Failed" | "Cancelled",
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockReference(tx, referenceId);
      await tx.$queryRaw`SELECT id FROM "order"
        WHERE user_id = ${userId} AND reference_id = ${referenceId} FOR UPDATE`;
      const { count } = await tx.order.updateMany({
        where: {
          userId,
          referenceId,
          status: OrderStatus.Pending,
          payment: null,
        },
        data: { status },
      });
      return count === 1;
    });
  }

  async updateOrderStatus(
    orderId: number,
    status: OrderStatus,
  ): Promise<OrderDto> {
    this.logger.verbose(`updateOrderStatus(${orderId}) - status: ${status}`);
    const order = await this.prisma.order.update({
      where: { id: orderId },
      data: { status },
    });
    // JSON.parse(JSON.stringify()) converts Prisma Decimal to string via toJSON()
    return plainToInstance(OrderDto, JSON.parse(JSON.stringify(order)), {
      excludeExtraneousValues: true,
    });
  }

  async getOrderByReferenceId(referenceId: string): Promise<OrderDto | null> {
    this.logger.verbose(`getOrderByReferenceId(${referenceId})`);
    const order = await this.prisma.order.findUnique({
      where: { referenceId },
      include: {
        items: {
          include: {
            product: true,
          },
        },
        payment: true,
      },
    });

    if (!order) {
      return null;
    }

    // JSON.parse(JSON.stringify()) converts Prisma Decimal to string via toJSON()
    return plainToInstance(OrderDto, JSON.parse(JSON.stringify(order)), {
      excludeExtraneousValues: true,
    });
  }

  async getOrderById(orderId: number): Promise<OrderDto> {
    this.logger.verbose(`getOrderById(${orderId})`);
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          select: {
            productId: true,
            quantity: true,
            priceAtPurchase: true,
            product: {
              select: {
                id: true,
                name: true,
                imageUrl: true,
                estimatedPrice: true,
              },
            },
          },
        },
        payment: true,
      },
    });

    // JSON.parse(JSON.stringify()) converts Prisma Decimal to string via toJSON()
    return plainToInstance(OrderDto, JSON.parse(JSON.stringify(order)), {
      excludeExtraneousValues: true,
    });
  }
}
