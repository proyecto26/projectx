import type { ShippingAddressDto } from "@projectx/models";
import { ArrowRight, ChevronRight } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import type { AddressDraft } from "./addressDraft";

const line = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u);
const address = z.object({
  name: line,
  address: line,
  city: line,
  region: line,
  postalCode: line,
  country: line,
});
const fields = [
  ["name", "Full name", "name", "Enter your full name."],
  ["address", "Street address", "address-line1", "Enter a street address."],
  ["city", "City", "address-level2", "Enter a city."],
  ["region", "State or region", "address-level1", "Enter a region."],
  ["postalCode", "Postal code", "postal-code", "Enter a postal code."],
  ["country", "Country", "country-name", "Enter a country."],
] as const;

export function ShippingForm({
  draft,
  onDraft,
  onContinue,
}: {
  draft: AddressDraft;
  onDraft: (value: AddressDraft) => void;
  onContinue: (value: ShippingAddressDto) => void;
}) {
  const [invalid, setInvalid] = useState<string[]>([]);

  return (
    <section className="mx-auto w-full max-w-xl px-4 py-6 sm:py-12">
      <div className="rounded-2xl border border-gray-200 bg-white p-5 text-gray-950 sm:p-8 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-50">
        <ol
          aria-label="Checkout steps"
          className="flex items-center gap-2 font-medium text-sm"
        >
          <li aria-current="step" className="text-teal-800 dark:text-teal-300">
            1. Shipping
          </li>
          <li className="flex items-center gap-2 text-gray-600 dark:text-gray-300">
            <ChevronRight aria-hidden="true" size={16} /> 2. Payment
          </li>
        </ol>
        <h1 className="mt-4 font-bold text-2xl">Shipping address</h1>
        <p className="mt-1 text-gray-600 text-sm dark:text-gray-300">
          Review shipping and the final total before you pay.
        </p>
        <form
          method="post"
          noValidate
          className="mt-6 grid grid-cols-2 gap-4"
          onChange={(event) =>
            onDraft(Object.fromEntries(new FormData(event.currentTarget)))
          }
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const result = address.safeParse(
              Object.fromEntries(new FormData(form)),
            );
            if (result.success) {
              onContinue(result.data);
              return;
            }
            const errors = result.error.issues.map((e) => String(e.path[0]));
            setInvalid(errors);
            const first = form.elements.namedItem(errors[0] ?? "");
            if (first instanceof HTMLInputElement) first.focus();
          }}
        >
          {fields.map(([name, label, autocomplete, message]) => {
            const id = `shipping-${name}`;
            const error = invalid.includes(name);
            return (
              <div
                key={name}
                className={
                  name === "name" || name === "address"
                    ? "col-span-2"
                    : "min-w-0"
                }
              >
                <label htmlFor={id} className="block font-medium text-sm">
                  {label}
                </label>
                <input
                  id={id}
                  name={name}
                  type="text"
                  required
                  maxLength={120}
                  defaultValue={draft[name]}
                  autoComplete={`shipping ${autocomplete}`}
                  aria-invalid={error}
                  aria-describedby={error ? `${id}-error` : undefined}
                  className="mt-1 min-h-12 w-full min-w-0 rounded-xl border border-gray-400 bg-transparent px-3 text-base focus-visible:outline-2 focus-visible:outline-teal-700 focus-visible:outline-offset-2 aria-invalid:border-red-700 dark:border-gray-500 dark:aria-invalid:border-red-400 dark:focus-visible:outline-teal-300"
                  onChange={(event) => {
                    if (
                      error &&
                      line.safeParse(event.currentTarget.value).success
                    )
                      setInvalid((prev) =>
                        prev.filter((field) => field !== name),
                      );
                  }}
                />
                {error && (
                  <p
                    id={`${id}-error`}
                    className="mt-1 text-red-700 text-sm dark:text-red-300"
                  >
                    {message}
                  </p>
                )}
              </div>
            );
          })}
          <button
            type="submit"
            className="col-span-2 mt-2 flex min-h-12 items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 font-semibold text-white hover:bg-teal-800 focus-visible:outline-2 focus-visible:outline-teal-700 focus-visible:outline-offset-2 dark:focus-visible:outline-teal-300"
          >
            Continue to payment <ArrowRight aria-hidden="true" size={18} />
          </button>
        </form>
      </div>
    </section>
  );
}
