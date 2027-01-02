import { createHmac } from "node:crypto";
import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  AuthService,
  type LoginDelivery,
  requestLoginCodeUpdate,
  verifyLoginCodeUpdate,
} from "@projectx/core";
import {
  type AuthRequestCodeDto,
  AuthResponseDto,
  type AuthVerifyDto,
} from "@projectx/models";
import {
  ClientService,
  getWorkflowDescription,
  isWorkflowRunning,
} from "@proyecto26/temporal-workflows";
import { WithStartWorkflowOperation } from "@temporalio/client";
import { WorkflowIdConflictPolicy } from "@temporalio/common";
import { plainToInstance } from "class-transformer";

import { loginUserWorkflow } from "../workflows";

@Injectable()
export class AppService {
  private readonly taskQueue: string;
  private readonly loginSecret: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly clientService: ClientService,
    private readonly authService: AuthService,
  ) {
    const taskQueue = this.configService.get<string>("temporal.taskQueue");
    if (!taskQueue) {
      throw new Error("Task queue not found");
    }
    this.taskQueue = taskQueue;
    this.loginSecret =
      this.configService.getOrThrow<string>("LOGIN_CODE_SECRET");
  }

  /** Temporal writes workflow IDs in its logs, so the email can't be part of it. */
  getWorkflowIdByEmail(email: string) {
    const digest = createHmac("sha256", this.loginSecret).update(email);
    return `login-${digest.digest("hex")}`;
  }

  getWorkflowClient() {
    const workflowClient = this.clientService.client?.workflow;
    if (!workflowClient) {
      throw new HttpException(
        "The workflow client was not initialized correctly",
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    return workflowClient;
  }

  async login({ email, resend }: AuthRequestCodeDto) {
    const client = this.getWorkflowClient();
    const startWorkflowOperation = new WithStartWorkflowOperation(
      loginUserWorkflow,
      {
        args: [{ email }],
        taskQueue: this.taskQueue,
        workflowId: this.getWorkflowIdByEmail(email),
        workflowIdConflictPolicy: WorkflowIdConflictPolicy.USE_EXISTING,
        searchAttributes: { Email: [email] },
      },
    );

    let delivery: LoginDelivery;
    try {
      // Bound the HTTP wait even when no worker is polling the task queue.
      delivery = await client.withDeadline(Date.now() + 15_000, () =>
        client.executeUpdateWithStart(requestLoginCodeUpdate, {
          startWorkflowOperation,
          args: [resend === true],
        }),
      );
    } catch {
      throw new HttpException(
        "Could not request a login code",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const { status, retryAfterSeconds } = delivery;
    if (status === "failed") {
      throw new HttpException(
        "Could not send a login code",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (status === "cooldown") {
      throw new HttpException(
        { message: "Wait before requesting a new code", retryAfterSeconds },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return {
      message:
        status === "sent"
          ? "Login email sent successfully"
          : "Login email already sent",
      retryAfterSeconds,
    };
  }

  /**
   * Verifies the login code and returns an access token.
   * @param body AuthVerifyDto containing the user's email and verification code.
   * @returns AuthResponseDto containing the access token and user information.
   */
  async verifyLoginCode(body: AuthVerifyDto) {
    const workflowId = this.getWorkflowIdByEmail(body.email);

    const description = await getWorkflowDescription(
      this.getWorkflowClient(),
      workflowId,
    );
    const isLoginRunning = isWorkflowRunning(description);

    if (!isLoginRunning) {
      throw new HttpException("The code has expired", HttpStatus.BAD_REQUEST);
    }

    const handle = this.getWorkflowClient().getHandle(workflowId);
    const result = await handle.executeUpdate(verifyLoginCodeUpdate, {
      args: [body.code],
    });
    if (!result?.user) {
      throw new HttpException(
        "Invalid verification code",
        HttpStatus.UNAUTHORIZED,
      );
    }

    return plainToInstance(AuthResponseDto, {
      user: result.user,
      accessToken: await this.authService.createAccessToken(result.user),
    });
  }
}
