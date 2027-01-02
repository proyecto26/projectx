import { createMock } from "@golevelup/ts-jest";
import { NotFoundException } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { AdminGuard, JwtAuthGuard } from "@projectx/core";
import type { PrismaService } from "@projectx/db";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { CustomerAdminController } from "./customer-admin.controller";
import { CustomerAdminService } from "./customer-admin.service";
import { CustomerIdDto, CustomerListDto } from "./dto/customer-admin.dto";

describe("Admin customers", () => {
  it("requires a session and active admin membership for both reads", () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, CustomerAdminController),
    ).toEqual([JwtAuthGuard, AdminGuard]);
  });
  it("bounds list filters and customer ids", async () => {
    for (const page of ["0", "-2", "1000001", "3.4"])
      expect(
        await validate(plainToInstance(CustomerListDto, { page })),
      ).not.toHaveLength(0);
    expect(
      await validate(
        plainToInstance(CustomerListDto, { search: "a".repeat(101) }),
      ),
    ).not.toHaveLength(0);
    expect(
      await validate(plainToInstance(CustomerIdDto, { id: "2147483648" })),
    ).not.toHaveLength(0);
    expect(plainToInstance(CustomerListDto, {}).page).toBe(1);
  });
  it("counts and pages only customers with orders, with literal search characters", async () => {
    const db = createMock<PrismaService>();
    const createdAt = new Date();
    db.user.count = jest.fn().mockResolvedValue(11);
    db.user.findMany = jest
      .fn()
      .mockResolvedValue([
        { id: 7, _count: { orders: 2 }, orders: [{ createdAt }] },
      ]);
    db.$transaction = jest.fn().mockImplementation((rows) => Promise.all(rows));
    const result = await new CustomerAdminService(db).list({
      page: 2,
      search: "A_B",
    });
    const where = {
      deletedAt: null,
      orders: { some: {} },
      AND: [
        {
          OR: expect.arrayContaining([
            { email: { contains: "A\\_B", mode: "insensitive" } },
          ]),
        },
      ],
    };
    expect(db.user.count).toHaveBeenCalledWith({ where });
    expect(db.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where, skip: 10, take: 10 }),
    );
    expect(result).toEqual({
      total: 11,
      limit: 10,
      customers: [{ id: 7, orderCount: 2, lastOrderAt: createdAt }],
    });
  });
  it("limits history to this customer and omits addresses and payment details", async () => {
    const db = createMock<PrismaService>();
    db.user.findFirst = jest
      .fn()
      .mockResolvedValueOnce({
        id: 7,
        _count: { orders: 12 },
        orders: [{ id: 2, totalPrice: "8.99" }],
      })
      .mockResolvedValueOnce(null);
    const service = new CustomerAdminService(db);
    expect(await service.history(7, 2)).toEqual({
      customer: { id: 7 },
      total: 12,
      limit: 10,
      orders: [{ id: 2, totalPrice: 8.99 }],
    });
    expect(db.user.findFirst).toHaveBeenCalledWith({
      where: { id: 7, deletedAt: null, orders: { some: {} } },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        createdAt: true,
        _count: { select: { orders: true } },
        orders: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: 10,
          take: 10,
          select: { id: true, createdAt: true, status: true, totalPrice: true },
        },
      },
    });
    await expect(service.history(9, 1)).rejects.toThrow(NotFoundException);
  });
});
