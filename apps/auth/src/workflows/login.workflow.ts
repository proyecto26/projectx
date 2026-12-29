import {
  getLoginStateQuery,
  LOGIN_WORKFLOW_TIMEOUT,
  LoginCodeExpiredException,
  type LoginDelivery,
  LoginWorkflowCodeStatus,
  type LoginWorkflowData,
  type LoginWorkflowState,
  LoginWorkflowStatus,
  requestLoginCodeUpdate,
  UnkownException,
  verifyLoginCodeUpdate,
} from "@projectx/core/workflows";
import {
  ApplicationFailure,
  allHandlersFinished,
  condition,
  isCancellation,
  patched,
  proxyActivities,
  setHandler,
} from "@temporalio/workflow";

import type { ActivitiesService } from "../app/activities/activities.service";

const RESEND_SECONDS = 30;

const { verifyLoginCode } = proxyActivities<ActivitiesService>({
  startToCloseTimeout: "5 seconds",
  retry: {
    initialInterval: "2s",
    maximumInterval: "10s",
    maximumAttempts: 10,
    backoffCoefficient: 2,
    nonRetryableErrorTypes: [UnkownException.name],
  },
});

export async function loginUserWorkflow(
  data: LoginWorkflowData,
): Promise<void> {
  const state: LoginWorkflowState = {
    codeStatus: LoginWorkflowCodeStatus.PENDING,
    status: LoginWorkflowStatus.PENDING,
  };
  // Existing runs may have recorded verification activities even after a
  // rejection. Keep those commands until this run receives its first new update.
  let trackDelivery = patched("login-delivery-v1");
  let legacyRejectedHash: string | undefined;
  const { sendLoginEmail } = proxyActivities<ActivitiesService>({
    ...(trackDelivery && { scheduleToCloseTimeout: "12 seconds" }),
    startToCloseTimeout: "5 seconds",
    retry: {
      initialInterval: "2s",
      maximumInterval: "10s",
      maximumAttempts: 10,
      backoffCoefficient: 1.5,
      nonRetryableErrorTypes: [UnkownException.name],
    },
  });

  let resendAt = 0;
  let closing = false;
  let verifying = false;
  const failed: LoginDelivery = { status: "failed", retryAfterSeconds: 0 };

  async function deliver(): Promise<LoginDelivery> {
    // Retire the previous hash before scheduling a replacement. Temporal retries
    // this activity with the same idempotency key, a new activity has its own.
    state.code = undefined;
    state.codeStatus = LoginWorkflowCodeStatus.PENDING;
    try {
      const { hashedValue, ok } = await sendLoginEmail(data.email);
      if (ok) {
        state.code = hashedValue;
        state.codeStatus = LoginWorkflowCodeStatus.SENT;
        // Date.now() uses Temporal's replay-safe workflow clock in this isolate.
        resendAt = Date.now() + RESEND_SECONDS * 1000;
        return { status: "sent", retryAfterSeconds: RESEND_SECONDS };
      }
      if (!trackDelivery) legacyRejectedHash = hashedValue;
    } catch (error) {
      if (!trackDelivery) state.status = LoginWorkflowStatus.FAILED;
      else if (isCancellation(error)) throw error;
    }
    state.codeStatus = LoginWorkflowCodeStatus.ERROR_SENDING_EMAIL;
    return failed;
  }

  setHandler(getLoginStateQuery, () => state);
  setHandler(verifyLoginCodeUpdate, async (code: number) => {
    const hash = state.code ?? legacyRejectedHash;
    if (!trackDelivery && !hash) {
      throw ApplicationFailure.nonRetryable("Login code not found");
    }
    if (!hash || (trackDelivery && (state.user || verifying || closing)))
      return {};
    verifying = true;
    try {
      const user = await verifyLoginCode(data.email, code, hash);
      if (!state.code) return {};
      if (user) state.user = user;
      return { user };
    } finally {
      verifying = false;
    }
  });

  // Coalesce a first request, concurrent tabs and double clicks into one send.
  let delivery = deliver();
  setHandler(requestLoginCodeUpdate, async (resend) => {
    trackDelivery = true;
    legacyRejectedHash = undefined;
    if (state.user || verifying || closing) return failed;
    if (state.codeStatus === LoginWorkflowCodeStatus.PENDING) return delivery;
    if (state.codeStatus === LoginWorkflowCodeStatus.SENT) {
      const retryAfterSeconds = Math.max(
        0,
        Math.ceil((resendAt - Date.now()) / 1000),
      );
      if (!resend || retryAfterSeconds > 0) {
        return { status: resend ? "cooldown" : "existing", retryAfterSeconds };
      }
    }
    delivery = deliver();
    return delivery;
  });

  // Each replacement gets a full lifetime, including a resend just before expiry.
  while (!state.user) {
    const current = delivery;
    await current;
    // The old workflow completed after an exhausted activity, without a timer.
    if (state.status === LoginWorkflowStatus.FAILED) return;
    const changed = await condition(
      () => !!state.user || current !== delivery,
      LOGIN_WORKFLOW_TIMEOUT,
    );
    if (!changed) break;
  }

  closing = true;
  await condition(allHandlersFinished);
  if (!state.user) {
    state.status = LoginWorkflowStatus.FAILED;
    throw ApplicationFailure.nonRetryable(
      "User login code expired",
      LoginCodeExpiredException.name,
    );
  }
  state.status = LoginWorkflowStatus.SUCCESS;
}
