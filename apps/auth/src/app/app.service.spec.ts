import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { Test } from "@nestjs/testing";
import { AuthService } from "@projectx/core";
import type { UserDto } from "@projectx/models";
import { ClientService } from "@proyecto26/temporal-workflows";

import { AppService } from "./app.service";

describe("AppService", () => {
  let service: AppService;

  beforeAll(async () => {
    const app = await Test.createTestingModule({
      providers: [
        AppService,
        {
          provide: ConfigService,
          useValue: new ConfigService({
            temporal: { taskQueue: "auth" },
            LOGIN_CODE_SECRET: "secret",
          }),
        },
        { provide: ClientService, useValue: {} },
        { provide: AuthService, useValue: {} },
      ],
    }).compile();

    service = app.get<AppService>(AppService);
  });

  it("should be defined", () => {
    expect(service).toBeDefined();
  });

  it("identifies a login without its email address", () => {
    const id = service.getWorkflowIdByEmail("ada@example.test");
    expect(id).toMatch(/^login-[0-9a-f]{64}$/);
    expect(service.getWorkflowIdByEmail("ada@example.test")).toBe(id);
    expect(service.getWorkflowIdByEmail("bob@example.test")).not.toBe(id);
  });
});

it("creates an access token without logging the buyer's email address", async () => {
  const log = jest.spyOn(Logger.prototype, "log").mockImplementation();
  const auth = new AuthService(new JwtService({ secret: "test" }));
  const user = { id: 7, email: "ada@example.test" } as UserDto;

  await expect(auth.createAccessToken(user)).resolves.toEqual(
    expect.any(String),
  );

  const logged = JSON.stringify(log.mock.calls);
  expect(logged).toContain("createAccessToken(7)");
  expect(logged).not.toContain(user.email);
  log.mockRestore();
});
