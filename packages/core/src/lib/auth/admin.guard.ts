import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
} from "@nestjs/common";
import { PrismaService } from "@projectx/db";
import type { AuthUser } from "../user";

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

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
