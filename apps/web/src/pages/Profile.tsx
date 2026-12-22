import { MapPin, ShieldCheck, UserRound } from "lucide-react";
import { useState } from "react";
import { Link, useFetcher, useSearchParams } from "react-router";
import { useAuthenticityToken } from "remix-utils/csrf/react";
import type { action, Profile } from "@/routes/profile";

const sections = [
  ["personal", "Personal info", UserRound],
  ["address", "Address", MapPin],
  ["security", "Security", ShieldCheck],
] as const;
const fields = {
  personal: [
    ["firstName", "First name", "given-name", 100],
    ["lastName", "Last name", "family-name", 100],
    ["username", "Username", "username", 60],
    ["phoneNumber", "Phone number", "tel", 100],
  ],
  address: [
    ["addressLine1", "Street address", "address-line1", 100],
    ["addressLine2", "Apartment, suite or unit", "address-line2", 50],
    ["city", "City", "address-level2", 100],
    ["state", "State or region", "address-level1", 100],
    ["postalCode", "Postal code", "postal-code", 10],
    ["country", "Country", "country-name", 100],
  ],
} as const;

function ProfileForm({
  user,
  section,
}: {
  user: Profile;
  section: keyof typeof fields;
}) {
  const csrf = useAuthenticityToken();
  const fetcher = useFetcher<typeof action>();
  const pending = fetcher.state !== "idle";
  const [edited, setEdited] = useState(false);
  return (
    <fetcher.Form
      method="post"
      onSubmit={() => setEdited(false)}
      onChange={() => setEdited(true)}
    >
      <input type="hidden" name="csrf" value={csrf} />
      <input type="hidden" name="section" value={section} />
      <fieldset
        key={JSON.stringify(user)}
        disabled={pending}
        className="grid gap-5 md:grid-cols-2"
      >
        {fields[section].map(([name, label, autocomplete, max]) => (
          <label key={name} className="flex flex-col gap-2 font-medium text-sm">
            {label}
            <input
              name={name}
              autoComplete={autocomplete}
              maxLength={max}
              type={name === "phoneNumber" ? "tel" : "text"}
              defaultValue={user[name] ?? ""}
              pattern={name === "username" ? "[a-z0-9._\\-]*" : undefined}
              aria-describedby={
                name === "username" ? "username-help" : undefined
              }
              className="h-12 w-full rounded-xl border border-(--input-border) bg-(--background) px-3 font-normal text-base"
            />
            {name === "username" && (
              <span
                id="username-help"
                className="font-normal text-(--muted-foreground)"
              >
                Use lowercase letters, digits, periods, underscores or hyphens.
              </span>
            )}
          </label>
        ))}
      </fieldset>
      <div className="mt-7 flex flex-col items-stretch gap-3 border-(--border) border-t pt-5 md:flex-row md:items-center md:justify-between">
        <p aria-live="polite" className="text-sm">
          {!pending &&
            !edited &&
            fetcher.data &&
            (fetcher.data.error ?? "Changes saved.")}
        </p>
        <button
          className="buyer-action rounded-xl px-6 font-semibold"
          disabled={pending}
          type="submit"
        >
          {pending ? "Saving…" : "Save changes"}
        </button>
      </div>
    </fetcher.Form>
  );
}

export function ProfilePage({ user }: { user: Profile }) {
  const [params] = useSearchParams();
  const [section, title] =
    sections.find(([key]) => key === params.get("section")) ?? sections[0];
  return (
    <div className="mx-auto max-w-5xl py-3 md:py-10">
      <h1 className="font-bold text-3xl tracking-tight md:text-4xl">
        Your profile
      </h1>
      <p className="mt-2 break-all text-(--muted-foreground)">{user.email}</p>
      <div className="mt-6 grid gap-6 md:mt-10 md:grid-cols-[13rem_1fr] md:gap-10">
        <nav
          aria-label="Profile settings"
          className="flex items-start justify-between gap-1 md:flex-col md:justify-start"
        >
          {sections.map(([key, label, Icon]) => (
            <Link
              key={key}
              to={key === "personal" ? "/profile" : `?section=${key}`}
              aria-current={key === section ? "page" : undefined}
              className="flex min-h-11 items-center gap-3 rounded-xl px-2 font-semibold text-sm hover:bg-(--muted) aria-[current=page]:bg-(--accent) aria-[current=page]:text-(--primary) md:w-full md:px-4 md:text-base"
            >
              <Icon aria-hidden size={19} className="hidden md:block" />
              {label}
            </Link>
          ))}
        </nav>
        <section className="min-w-0 md:rounded-2xl md:border md:border-(--border) md:p-7">
          <h2 className="mb-6 font-bold text-xl">{title}</h2>
          {section === "security" ? (
            <>
              <p>
                We send a one-time sign-in code to your email. You don’t need a
                password.
              </p>
              <Link
                className="mt-6 inline-flex min-h-11 items-center font-semibold text-(--primary) underline"
                to="/logout"
              >
                Sign out of this device
              </Link>
            </>
          ) : (
            <ProfileForm key={section} section={section} user={user} />
          )}
        </section>
      </div>
    </div>
  );
}
