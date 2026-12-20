import { createHmac } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { compareValue, hashValue } from "@projectx/core";
import { LOGIN_CODE_MINUTES } from "@projectx/core/workflows";
import {
  EmailAuthorizationError,
  EmailService,
  EmailValidationError,
} from "@projectx/email";
import type { UserDto } from "@projectx/models";
import { activityInfo } from "@temporalio/activity";

import { UserService } from "../user/user.service";

@Injectable()
export class ActivitiesService {
  private readonly loginSecret: string;
  constructor(
    @Inject(EmailService) private readonly emailService: EmailService,
    @Inject(UserService) private readonly userService: UserService,
    @Inject(ConfigService) config: ConfigService,
  ) {
    this.loginSecret = config.getOrThrow<string>("LOGIN_CODE_SECRET");
  }

  async sendLoginEmail(email: string) {
    const { workflowExecution, activityId, scheduledTimestampMs } =
      activityInfo();
    if (!workflowExecution)
      throw new Error("Login requires a workflow execution");
    // A retry can follow a lost response. Recreate the same payload without
    // persisting the code or depending on the worker's local clock.
    const idempotencyKey = `login/${workflowExecution.runId}/${activityId}`;
    const code =
      createHmac("sha256", this.loginSecret)
        .update(JSON.stringify([idempotencyKey, email]))
        .digest()
        .readUIntBE(0, 6) % 1_000_000;
    const textCode = String(code).padStart(6, "0");
    const hashedValue = await hashValue(textCode);
    try {
      await this.emailService.sendLoginEmail(
        {
          token: textCode,
          expiresInMinutes: LOGIN_CODE_MINUTES,
          userName: email.split("@")[0] ?? "",
          year: new Date(scheduledTimestampMs).getUTCFullYear(),
        },
        email,
        idempotencyKey,
      );
    } catch (error) {
      if (error instanceof EmailAuthorizationError)
        return { hashedValue, error: "Unauthorized", ok: false };
      if (error instanceof EmailValidationError)
        return {
          hashedValue,
          error: error.name,
          statusCode: error.statusCode,
          ok: false,
        };
      throw error;
    }

    return { hashedValue, ok: true };
  }

  async verifyLoginCode(email: string, code: number, hashedCode: string) {
    let user: UserDto | undefined;
    const isValid = await compareValue(
      code.toString().padStart(6, "0"),
      hashedCode,
    );
    if (isValid) {
      user = await this.userService.getOrCreate(email);
    }
    return user;
  }
}
