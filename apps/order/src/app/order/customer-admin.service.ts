import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "@projectx/db";
import type { CustomerListDto } from "./dto/customer-admin.dto";

const limit = 10;
const customers = { deletedAt: null, orders: { some: {} } };
const identity = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  createdAt: true,
  _count: { select: { orders: true } },
} as const;
const newestFirst = [{ createdAt: "desc" as const }, { id: "desc" as const }];

@Injectable()
export class CustomerAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async list({ search, page }: CustomerListDto) {
    const terms = search?.trim().split(/\s+/).filter(Boolean) ?? [];
    const where = {
      ...customers,
      AND: terms.map((term) => {
        const match = {
          contains: term.replace(/[\\%_]/g, "\\$&"),
          mode: "insensitive" as const,
        };
        return {
          OR: [{ firstName: match }, { lastName: match }, { email: match }],
        };
      }),
    };
    const [total, rows] = await this.prisma.$transaction(
      [
        this.prisma.user.count({ where }),
        this.prisma.user.findMany({
          where,
          orderBy: newestFirst,
          skip: (page - 1) * limit,
          take: limit,
          select: {
            ...identity,
            orders: {
              orderBy: newestFirst,
              take: 1,
              select: { createdAt: true },
            },
          },
        }),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    return {
      total,
      limit,
      customers: rows.map(({ _count, orders, ...customer }) => ({
        ...customer,
        orderCount: _count.orders,
        lastOrderAt: orders[0]?.createdAt ?? null,
      })),
    };
  }

  async history(id: number, page: number) {
    const row = await this.prisma.user.findFirst({
      where: { ...customers, id },
      select: {
        ...identity,
        orders: {
          orderBy: newestFirst,
          skip: (page - 1) * limit,
          take: limit,
          select: { id: true, createdAt: true, status: true, totalPrice: true },
        },
      },
    });
    if (!row) throw new NotFoundException("Customer not found");
    const { _count, orders, ...customer } = row;
    return {
      customer,
      total: _count.orders,
      limit,
      orders: orders.map((order) => ({
        ...order,
        totalPrice: Number(order.totalPrice),
      })),
    };
  }
}
