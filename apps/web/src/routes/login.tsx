import type { AuthResponseDto } from "@projectx/models";
import axios from "axios";
import isInteger from "lodash/isInteger";
import { useEffect } from "react";
import { data, redirect, useSearchParams } from "react-router";

import { authAPIUrl } from "@/config/app.config.server";
import { getAuthSession, loginDestination } from "@/cookies/auth.server";
import { csrf } from "@/cookies/session.server";
import { clearAddressDraft } from "@/pages/checkout/addressDraft";
import { LoginPage } from "@/pages/LoginPage";
import { logger } from "@/services/logger.server";
import { visitorHeaders } from "@/services/visitor.server";
import type { Route } from "./+types/login";

enum FormIntents {
  LOGIN = "login",
  RESEND = "resend",
  VERIFY_CODE = "verify-code",
}

const AUTH_API = `${authAPIUrl}/auth`;

function loginError(error: unknown, message: string) {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  if (status === 429)
    return data(
      { error: "Too many attempts. Try again in five minutes.", ok: false },
      { status },
    );
  // The Axios error can include the code and the visitor address.
  logger.error({ status }, message);
  return { error: message, ok: false };
}

export const action = async ({ request }: Route.ActionArgs) => {
  const formData = await request.clone().formData();
  try {
    await csrf.validate(formData, request.headers);
  } catch {
    return data(
      { ok: false, error: "Your form expired. Please try again." },
      { status: 403 },
    );
  }
  const headers = visitorHeaders(request);
  const email = formData.get("email");
  const intent = formData.get("intent");
  if (intent === FormIntents.LOGIN || intent === FormIntents.RESEND) {
    const resend = intent === FormIntents.RESEND;
    try {
      const response = await axios.post<{ retryAfterSeconds: number }>(
        `${AUTH_API}/login`,
        resend ? { email, resend } : { email },
        { headers },
      );
      return {
        ok: true,
        intent,
        retryAfterSeconds: response.data.retryAfterSeconds,
      };
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 429) {
        const retryAfterSeconds = error.response.data?.retryAfterSeconds;
        if (
          resend &&
          Number.isInteger(retryAfterSeconds) &&
          retryAfterSeconds > 0
        ) {
          return data(
            {
              ok: false,
              error: "Please wait before requesting another code.",
              retryAfterSeconds,
            },
            { status: 429 },
          );
        }
      }
      return loginError(error, "We couldn’t send your code. Please try again.");
    }
  } else if (intent === FormIntents.VERIFY_CODE) {
    const code = formData.get("code");
    if (!isInteger(Number(code))) {
      return { error: "Invalid code", ok: false };
    }
    try {
      const { data } = await axios.post<AuthResponseDto>(
        `${AUTH_API}/verify-code`,
        {
          email,
          code: Number(code),
        },
        { headers },
      );
      const { setAuthUser, setAuthAccessToken, commitSession } =
        await getAuthSession(request);
      setAuthUser(data.user);
      setAuthAccessToken(data.accessToken);
      const checkout = formData.get("checkout");
      const destination =
        typeof checkout === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          checkout,
        )
          ? `/checkout/${checkout}`
          : (loginDestination(formData.get("returnTo")) ?? "/marketplace");
      return redirect(destination, {
        status: 302,
        headers: {
          "Set-Cookie": await commitSession(),
        },
      });
    } catch (error) {
      return loginError(error, "Invalid code");
    }
  }

  return { error: "Invalid intent", ok: false };
};

export default function Index() {
  const [params] = useSearchParams();
  const checkout = params.has("checkout");
  // Signing out ends here. Only a sign-in for a checkout goes back to its form.
  useEffect(() => {
    if (!checkout) clearAddressDraft();
  }, [checkout]);
  return <LoginPage />;
}
