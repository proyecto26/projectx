import { data } from "react-router";
import { z } from "zod";

import { authAPIUrl } from "@/config/app.config.server";
import {
  getAccessTokenOrRedirect,
  getAuthSession,
  logoutRedirect,
} from "@/cookies/auth.server";
import { csrf } from "@/cookies/session.server";
import { ProfilePage } from "@/pages/Profile";
import { visitorHeaders } from "@/services/visitor.server";
import type { Route } from "./+types/profile";

export const meta = () => [{ title: "Your profile · ProjectX" }];
export const headers = () => ({ "Cache-Control": "private, no-store" });

const text = z.string().trim().max(100);
const personal = z.object({
  firstName: text,
  lastName: text,
  username: z
    .string()
    .trim()
    .max(60)
    .regex(/^[a-z0-9._-]*$/)
    .transform((value) => value || null),
  phoneNumber: text,
});
const address = z.object({
  addressLine1: text,
  addressLine2: text.max(50),
  city: text,
  state: text,
  postalCode: text.max(10),
  country: text,
});
const field = z.string().nullish();
const profile = z.object({
  id: z.number().int().positive(),
  email: z.string().min(1),
  firstName: field,
  lastName: field,
  username: field,
  phoneNumber: field,
  addressLine1: field,
  addressLine2: field,
  city: field,
  state: field,
  postalCode: field,
  country: field,
});

export type Profile = z.infer<typeof profile>;

async function requestProfile(
  request: Request,
  changes?: z.output<typeof personal> | z.output<typeof address>,
) {
  const token = await getAccessTokenOrRedirect(request);
  const response = await fetch(`${authAPIUrl}/auth/user`, {
    method: changes ? "PATCH" : "GET",
    headers: {
      ...visitorHeaders(request),
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: changes ? JSON.stringify(changes) : undefined,
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
    redirect: "error",
  }).catch(() => null);
  if (response && [401, 403, 404].includes(response.status))
    throw await logoutRedirect(request);
  if (!response?.ok) return { status: response?.status ?? 503, user: null };
  const parsed = profile.safeParse(await response.json().catch(() => null));
  return { status: parsed.success ? 200 : 502, user: parsed.data ?? null };
}

export async function loader({ request }: Route.LoaderArgs) {
  const { user } = await requestProfile(request);
  return data({ user }, { status: user ? 200 : 502 });
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  try {
    await csrf.validate(form, request.headers);
  } catch {
    return data(
      { error: "The form expired. Reload your profile and try again." },
      { status: 403 },
    );
  }
  const section = form.get("section");
  const schema =
    section === "personal" ? personal : section === "address" ? address : null;
  const changes = schema?.safeParse(Object.fromEntries(form));
  if (!changes?.success)
    return data({ error: "Check the fields and try again." }, { status: 400 });

  const { user, status } = await requestProfile(request, changes.data);
  if (!user) {
    if (status === 409)
      return data(
        { error: "That username is taken. Try another." },
        { status },
      );
    if (status === 400)
      return data(
        { error: "Check the values you entered and try again." },
        { status },
      );
    return data(
      {
        error:
          "We couldn’t confirm your changes. Reload to check your profile.",
      },
      { status: 502 },
    );
  }
  const session = await getAuthSession(request);
  const identity = session.getAuthUser();
  if (identity) {
    // Only refresh identity fields used outside Profile.
    session.setAuthUser(
      Object.assign(identity, {
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
      }),
    );
  }
  return data(
    { error: null },
    { headers: { "Set-Cookie": await session.commitSession() } },
  );
}

export default function ProfileRoute({ loaderData }: Route.ComponentProps) {
  if (!loaderData.user)
    return (
      <section className="mx-auto max-w-xl py-12">
        <h1 className="font-bold text-2xl">We couldn’t load your profile</h1>
        <a className="mt-4 inline-block underline" href="/profile">
          Try again
        </a>
      </section>
    );
  return <ProfilePage user={loaderData.user} />;
}
