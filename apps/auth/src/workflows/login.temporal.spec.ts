import { randomUUID } from "node:crypto";
import path from "node:path";
import { createMock } from "@golevelup/ts-jest";
import { ConfigService } from "@nestjs/config";
import type { AuthService } from "@projectx/core";
import {
  getLoginStateQuery,
  verifyLoginCodeUpdate,
} from "@projectx/core/workflows";
import { type EmailService, EmailValidationError } from "@projectx/email";
import type { ClientService } from "@proyecto26/temporal-workflows";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
  bundleWorkflowCode,
  DefaultLogger,
  Runtime,
  Worker,
} from "@temporalio/worker";
import { ActivitiesService } from "../app/activities/activities.service";
import { AppService } from "../app/app.service";
import type { UserService } from "../app/user/user.service";

const taskQueue = "login-test";
const email = "shopper@example.test";

test("provider rejection, immediate retry and rate-limited replacement with a fresh lifetime", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    await env.connection.operatorService.addSearchAttributes({
      namespace: "default",
      searchAttributes: { Email: 2 },
    });
    const clients = createMock<ClientService>();
    clients.client = env.client;
    const config = new ConfigService({
      temporal: { taskQueue },
      LOGIN_CODE_SECRET: randomUUID(),
    });
    const app = new AppService(config, clients, createMock<AuthService>());
    // Reject before delivery, then simulate losing a provider response.
    const provider = createMock<EmailService>();
    provider.sendLoginEmail
      .mockRejectedValueOnce(new EmailValidationError("validation_error"))
      .mockRejectedValueOnce(new Error("Response lost"))
      .mockResolvedValue({ id: "accepted" });
    const users = createMock<UserService>();
    users.getOrCreate.mockResolvedValue({ id: 1, email } as never);
    const activities = new ActivitiesService(provider, users, config);
    const workflowBundle = await bundleWorkflowCode({
      workflowsPath: path.join(__dirname, "index.ts"),
      logger: new DefaultLogger("ERROR"),
    });
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle,
      activities: {
        sendLoginEmail: activities.sendLoginEmail.bind(activities),
        verifyLoginCode: activities.verifyLoginCode.bind(activities),
      },
    });

    const history = await worker.runUntil(async () => {
      const login = (resend = false) => app.login({ email, resend });
      const handle = env.client.workflow.getHandle(
        app.getWorkflowIdByEmail(email),
      );
      const verify = async (index: number) => {
        const token = provider.sendLoginEmail.mock.calls[index]?.[0].token;
        const result = await handle.executeUpdate(verifyLoginCodeUpdate, {
          args: [Number(token)],
        });
        return result.user?.id;
      };

      await expect(login()).rejects.toMatchObject({ status: 503 });
      expect(provider.sendLoginEmail).toHaveBeenCalledTimes(1);
      const rejected = await handle.query(getLoginStateQuery);
      expect(rejected?.code).toBeUndefined();
      await expect(verify(0)).resolves.toBeUndefined();

      await expect(login()).resolves.toMatchObject({ retryAfterSeconds: 30 });
      await expect(login()).resolves.toMatchObject({
        message: "Login email already sent",
      });
      await expect(login(true)).rejects.toMatchObject({
        status: 429,
        response: { retryAfterSeconds: expect.any(Number) },
      });
      expect(provider.sendLoginEmail).toHaveBeenCalledTimes(3);
      const attempts = provider.sendLoginEmail.mock.calls;
      expect(attempts[1]?.[2]).toBe(attempts[2]?.[2]);
      expect(attempts[1]?.[0].token === attempts[2]?.[0].token).toBe(true);

      await env.sleep("9 minutes");
      await Promise.all([login(true), login()]);
      expect(provider.sendLoginEmail).toHaveBeenCalledTimes(4);
      const keys = provider.sendLoginEmail.mock.calls.map((call) => call[2]);
      expect(new Set(keys).size).toBe(3);
      await expect(verify(1)).resolves.toBeUndefined();
      expect(users.getOrCreate).not.toHaveBeenCalled();
      await env.sleep("2 minutes");
      await expect(verify(3)).resolves.toBe(1);
      await handle.result();
      return handle.fetchHistory();
    });
    await Worker.runReplayHistory({ workflowBundle }, history);
  } finally {
    await env.teardown();
  }
}, 180_000);
