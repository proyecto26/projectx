import type { ProductDto } from "@projectx/models";
import { Form, Link, useNavigation } from "react-router";
import { useAuthenticityToken } from "remix-utils/csrf/react";
import type { Route } from "../../routes/admin/+types/products";
import { type ProductFilters, productsUrl } from "./productsUrl";

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
function Options() {
  return (
    <>
      <option>Available</option>
      <option>Unavailable</option>
      <option>Discontinued</option>
    </>
  );
}

type ListProps = Extract<Route.ComponentProps["loaderData"], { mode: "list" }>;

export function ProductList({
  search,
  status,
  page,
  products,
  total,
  limit,
  saved,
}: ListProps) {
  const filters = { search, status, page };
  const url = (next: number) => productsUrl({ ...filters, page: next });
  return (
    <section className="mx-auto max-w-6xl space-y-5">
      <Link className="link inline-flex min-h-11 items-center" to="/admin">
        Dashboard
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-bold text-3xl tracking-tight">Products</h1>
          <p className="text-base-content/75">
            {total} {total === 1 ? "product" : "products"}
          </p>
        </div>
        <Link
          className="btn btn-primary min-h-11 rounded-xl"
          to={productsUrl(filters, { edit: "new" })}
        >
          Add product
        </Link>
      </div>
      {saved && (
        <output className="alert alert-success">
          Product saved.{" "}
          <Link className="link" to={productsUrl(filters, { edit: saved })}>
            View product
          </Link>
        </output>
      )}
      <Form
        key={JSON.stringify([search, status])}
        method="get"
        className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto]"
      >
        <label className="grid gap-1 font-medium">
          Filter catalog
          <input
            className="input min-h-11 w-full rounded-xl border border-base-content/50 shadow-none"
            type="search"
            name="search"
            maxLength={100}
            defaultValue={search}
            placeholder="Name, SKU or category"
          />
        </label>
        <label className="grid gap-1 font-medium">
          Status
          <select
            className="select min-h-11 w-full rounded-xl border border-base-content/50 shadow-none"
            name="status"
            defaultValue={status}
          >
            <option value="">All statuses</option>
            <Options />
          </select>
        </label>
        <div className="flex gap-2">
          <button type="submit" className="btn min-h-11 flex-1">
            Apply
          </button>
          <Link
            to="/admin/products"
            className="btn btn-ghost min-h-11 rounded-xl"
          >
            Reset
          </Link>
        </div>
      </Form>
      <ul className="divide-y divide-base-300 rounded-box border border-base-300">
        {products.map((p) => (
          <li
            key={p.id}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 p-4 md:grid-cols-[minmax(0,1fr)_8rem_9rem_auto]"
          >
            <div className="col-span-full min-w-0 md:col-span-1">
              <h2 className="wrap-anywhere font-semibold">{p.name}</h2>
              <p className="wrap-anywhere text-base-content/70 text-sm">
                {p.category} · {p.sku}
              </p>
            </div>
            <p className="font-medium tabular-nums">
              {money.format(p.estimatedPrice)}
            </p>
            <span className="badge badge-outline">{p.status}</span>
            <Link
              className="btn col-span-full min-h-11 md:col-span-1"
              aria-label={`Edit ${p.name}`}
              to={productsUrl(filters, { edit: p.id })}
            >
              Edit
            </Link>
          </li>
        ))}
      </ul>
      {!products.length && (
        <p className="py-5 text-center">No products found.</p>
      )}
      {(page > 1 || page * limit < total) && (
        <nav
          aria-label="Product pages"
          className="flex items-center justify-between gap-4"
        >
          {page > 1 ? (
            <Link className="btn min-h-11" to={url(page - 1)}>
              Previous
            </Link>
          ) : (
            <span />
          )}
          <span>Page {page}</span>
          {page * limit < total ? (
            <Link className="btn min-h-11" to={url(page + 1)}>
              Next
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </section>
  );
}

export function ProductEditor({
  product,
  filters,
  error,
}: {
  product: ProductDto | null;
  filters: ProductFilters;
  error?: string;
}) {
  const csrf = useAuthenticityToken();
  const busy = useNavigation().state !== "idle";
  return (
    <section className="mx-auto max-w-2xl space-y-5">
      <Link
        className="link inline-flex min-h-11 items-center"
        to={productsUrl(filters)}
      >
        All products
      </Link>
      <h1 className="font-bold text-3xl tracking-tight">
        {product ? "Edit product" : "Add product"}
      </h1>
      {product && (
        <p className="wrap-anywhere text-base-content/70 text-sm">
          SKU {product.sku}
        </p>
      )}
      <Form method="post" className="grid gap-4" aria-busy={busy}>
        <input type="hidden" name="csrf" value={csrf} />
        <label className="grid gap-1 font-medium">
          Name
          <input
            name="name"
            className="input min-h-11 w-full rounded-xl border border-base-content/50 shadow-none"
            required
            maxLength={100}
            defaultValue={product?.name}
          />
        </label>
        <label className="grid gap-1 font-medium">
          Description
          <textarea
            name="description"
            className="textarea min-h-24 w-full rounded-xl border border-base-content/50 shadow-none"
            maxLength={5000}
            defaultValue={product?.description ?? ""}
          />
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-1 font-medium">
            Price (USD)
            <input
              type="number"
              inputMode="decimal"
              className="input min-h-11 w-full rounded-xl border border-base-content/50 shadow-none"
              name="estimatedPrice"
              required
              min="0.01"
              max="99999999.99"
              step="0.01"
              defaultValue={product?.estimatedPrice}
            />
          </label>
          <label className="grid gap-1 font-medium">
            Category
            <input
              name="category"
              className="input min-h-11 w-full rounded-xl border border-base-content/50 shadow-none"
              required
              maxLength={100}
              defaultValue={product?.category ?? ""}
            />
          </label>
        </div>
        <label className="grid gap-1 font-medium">
          Image URL
          <input
            name="imageUrl"
            className="input min-h-11 w-full rounded-xl border border-base-content/50 shadow-none"
            type="url"
            maxLength={2048}
            placeholder="https://"
            aria-describedby="image-help"
            defaultValue={product?.imageUrl ?? ""}
          />
        </label>
        <p className="text-base-content/75 text-sm" id="image-help">
          Optional. Use an HTTPS image from the public store bucket, Hugging
          Face, GitHub or Unsplash.
        </p>
        <label className="grid gap-1 font-medium">
          Status
          <select
            className="select min-h-11 w-full rounded-xl border border-base-content/50 shadow-none"
            name="status"
            defaultValue={product?.status ?? "Unavailable"}
          >
            <Options />
          </select>
        </label>
        <p className="text-base-content/75 text-sm">
          Only available products appear in the store. Changes apply to future
          orders.
        </p>
        {error && (
          <p className="alert alert-error" role="alert">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-3 border-base-300 border-t pt-4">
          <Link
            className="btn btn-ghost min-h-11 rounded-xl"
            to={productsUrl(filters)}
          >
            Cancel
          </Link>
          <button
            className="btn btn-primary min-h-11 rounded-xl"
            type="submit"
            disabled={busy}
          >
            {busy ? "Saving…" : "Save product"}
          </button>
        </div>
      </Form>
    </section>
  );
}
