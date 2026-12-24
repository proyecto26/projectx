import { createMock } from "@golevelup/ts-jest";
import type { ExecutionContext } from "@nestjs/common";
import type { PrismaService } from "@projectx/db";
import { AdminGuard } from "./admin.guard";

describe("AdminGuard", () => {
  const context = (id: number) =>
    createMock<ExecutionContext>({
      switchToHttp: () =>
        createMock<ReturnType<ExecutionContext["switchToHttp"]>>({
          getRequest: jest
            .fn()
            .mockReturnValue({ user: { id, roles: ["Admin"] } }),
        }),
    });
  it("checks active membership for each request, even with a previous admin claim", async () => {
    const lookup = jest
      .fn()
      .mockResolvedValueOnce({ userId: 7 })
      .mockResolvedValueOnce(null);
    const db = createMock<PrismaService>();
    db.userRole.findFirst = lookup;
    const guard = new AdminGuard(db);
    expect(await guard.canActivate(context(7))).toBe(true);
    expect(await guard.canActivate(context(7))).toBe(false);
    expect(lookup).toHaveBeenCalledWith({
      where: {
        userId: 7,
        user: { status: "Active", deletedAt: null },
        role: { name: "Admin" },
      },
      select: { userId: true },
    });
    expect(await guard.canActivate(context(Number.NaN))).toBe(false);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});
