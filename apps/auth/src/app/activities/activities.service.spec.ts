import { createMock } from "@golevelup/ts-jest";
import { ConfigService } from "@nestjs/config";
import { validateConfiguration } from "@projectx/core";
import { EmailService } from "@projectx/email";
import { activityInfo } from "@temporalio/activity";
import { EnvironmentVariables } from "../../config/env.config";
import type { UserService } from "../user/user.service";
import { ActivitiesService } from "./activities.service";

jest.mock("@temporalio/activity", () => ({
  ...jest.requireActual("@temporalio/activity"),
  activityInfo: jest.fn(),
}));

const email = "ada@example.test";
const secret = "local-only-stable-login-secret-1234";
const settings = {
  apiKey: "re_test",
  fromEmail: "login@example.test",
  fromName: "Demo Shop",
};
function setup() {
  const config = new ConfigService({
    email: settings,
    LOGIN_CODE_SECRET: secret,
  });
  const users = createMock<UserService>();
  const service = new ActivitiesService(
    new EmailService(config),
    users,
    config,
  );
  return { service, users };
}

function attempt(runId: string, attempt: number) {
  jest.mocked(activityInfo).mockReturnValue(
    createMock<ReturnType<typeof activityInfo>>({
      workflowExecution: { runId, workflowId: "login" },
      activityId: "1",
      attempt,
      scheduledTimestampMs: Date.UTC(2025, 11, 31, 23, 59, 59),
    }),
  );
}

describe("login email through Resend", () => {
  beforeEach(() => attempt("first", 1));
  afterEach(() => jest.restoreAllMocks());

  it("retries a lost response with the same MJML output, key and verifiable code", async () => {
    const send = jest
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("lost response"))
      .mockImplementation(async () => Response.json({ id: "accepted" }));
    const { service, users } = setup();
    await expect(service.sendLoginEmail(email)).rejects.toThrow(
      "Email delivery failed",
    );
    attempt("first", 2);
    const result = await service.sendLoginEmail(email);
    expect(result.ok).toBe(true);
    const request = send.mock.calls[0]?.[1];
    expect(new Headers(request?.headers).get("idempotency-key")).toBe(
      "login/first/1",
    );
    expect(
      new Headers(send.mock.calls[1]?.[1]?.headers).get("idempotency-key"),
    ).toBe("login/first/1");
    expect(send.mock.calls[1]?.[1]?.body).toEqual(request?.body);
    const message = JSON.parse(String(request?.body)) as { html: string };
    expect(message).toMatchObject({
      from: "Demo Shop <login@example.test>",
      to: email,
      subject: "ProjectX - Let's sign you up!",
    });
    expect(message.html).toContain("Hi, ada");
    expect(message.html.includes("undefined")).toBe(false);
    expect(message.html).toContain("This code will expire in 10 minutes.");
    expect(message.html).toContain("2025 MarketPlace");
    const token = message.html.match(/>\s*(\d{6})\s*</)?.[1];
    expect(token).toBeDefined();
    await service.verifyLoginCode(email, Number(token), result.hashedValue);
    expect(users.getOrCreate).toHaveBeenCalledWith(email);
    attempt("next", 1);
    await service.sendLoginEmail(email);
    expect(
      new Headers(send.mock.calls[2]?.[1]?.headers).get("idempotency-key"),
    ).toBe("login/next/1");
  });

  it.each([
    401, 403,
  ])("returns an unsuccessful login on HTTP %i", async (status) => {
    jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json(
          { message: "denied", name: "restricted_api_key", statusCode: status },
          { status },
        ),
      );
    await expect(setup().service.sendLoginEmail(email)).resolves.toMatchObject({
      ok: false,
      error: "Unauthorized",
    });
  });

  it("stops retrying a rejected login without exposing the provider message", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json(
        {
          message: "private diagnostic",
          name: "validation_error",
          statusCode: 422,
        },
        { status: 422 },
      ),
    );
    await expect(setup().service.sendLoginEmail(email)).resolves.toMatchObject({
      ok: false,
      error: "validation_error",
      statusCode: 422,
    });
  });

  it("rejects an ambiguous sender display name before delivery", () => {
    expect(
      () =>
        new EmailService(
          new ConfigService({
            email: { ...settings, fromName: "Demo, Inc" },
          }),
        ),
    ).toThrow("Invalid email sender name");
  });

  it.each([
    429, 503,
  ])("throws a sanitized retryable error on HTTP %i", async (status) => {
    jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json(
          { message: "private diagnostic", statusCode: status },
          { status },
        ),
      );
    await expect(setup().service.sendLoginEmail(email)).rejects.toThrow(
      /^Email delivery failed for auth_login$/,
    );
  });

  it.each([
    "apiKey",
    "fromName",
    "fromEmail",
  ])("requires %s before sending", (key) => {
    expect(
      () =>
        new EmailService(
          new ConfigService({ email: { ...settings, [key]: "" } }),
        ),
    ).toThrow("Email configuration is missing");
  });

  it("validates the auth secret and the new provider key", () => {
    const env = {
      NODE_ENV: "development",
      AUTH_PORT: 8081,
      JWT_SECRET: "test",
      LOGIN_CODE_SECRET: secret,
      RESEND_API_KEY: "re_test",
    };
    expect(() =>
      validateConfiguration(env, EnvironmentVariables),
    ).not.toThrow();
    for (const key of ["LOGIN_CODE_SECRET", "RESEND_API_KEY"])
      expect(() =>
        validateConfiguration({ ...env, [key]: "" }, EnvironmentVariables),
      ).toThrow();
  });
});
