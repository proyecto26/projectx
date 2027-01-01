import { Logger } from "@nestjs/common";
import { UserStatus } from "@projectx/models";
import { expect, it, vi } from "vitest";
import type { PrismaService } from "../src/lib/prisma.service";
import { UserRepositoryService } from "../src/lib/user/user-repository.service";

it("finds and creates users without logging their email address", async () => {
  const verbose = vi
    .spyOn(Logger.prototype, "verbose")
    .mockImplementation(() => undefined);
  const user = { id: 7, email: "ada@example.test", status: UserStatus.Active };
  const prisma = {
    user: {
      create: vi.fn().mockResolvedValue(user),
      findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValue(user),
    },
  } as unknown as PrismaService;
  const users = new UserRepositoryService(prisma);

  // The first call creates the user and the second one finds it.
  await expect(users.getOrCreate(user.email)).resolves.toMatchObject(user);
  await expect(users.getOrCreate(user.email)).resolves.toMatchObject(user);
  expect(prisma.user.create).toHaveBeenCalledOnce();

  const logged = JSON.stringify(verbose.mock.calls);
  expect(logged).toContain("created user 7");
  expect(logged).toContain("found user 7");
  expect(logged).not.toMatch(/ada|example\.test/);
});
