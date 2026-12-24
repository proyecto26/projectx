import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from "@nestjs/common";
import type { AuthUser } from "@projectx/core";
import { PrismaService } from "@projectx/db";

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext) {
    const { user } = context.switchToHttp().getRequest<{ user?: AuthUser }>();
    if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) return false;
    // Check current membership on every request, including after a role is revoked.
    const membership = await this.prisma.userRole.findFirst({
      where: {
        userId: user.id,
        user: { status: "Active", deletedAt: null },
        role: { name: "Admin" },
      },
      select: { userId: true },
    });
    return !!membership;
  }
}
