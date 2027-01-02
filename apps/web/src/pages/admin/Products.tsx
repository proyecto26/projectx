import type { ProductDto } from "@projectx/models";
import {
  ArrowLeft,
  Check,
  Copy,
  ImageOff,
  Pencil,
  Plus,
  Search,
  X,
} from "lucide-react";
import { useState } from "react";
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

const primary =
  "btn min-h-11 rounded-xl border-0 bg-teal-700 text-white shadow-none hover:bg-teal-800";
const columns =
  "items-center gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_8rem_9rem_6rem]";
function Thumbnail({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-lg bg-base-200 text-base-content/60">
      {src && !failed ? (
        <img
          ref={(image) => {
            if (image?.complete && !image.naturalWidth) setFailed(true);
          }}
          loading="lazy"
          alt=""
          src={src}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      ) : (
        <ImageOff aria-hidden size={18} />
      )}
    </div>
  );
}

function ProductActions({
  product,
  filters,
}: {
  product: ProductDto;
  filters: ProductFilters;
}) {
  const [status, setStatus] = useState<string>(product.status);
  const csrf = useAuthenticityToken();
  const busy = useNavigation().state !== "idle";
  const color =
    status === "Available"
      ? "bg-teal-100 text-teal-900"
      : status === "Unavailable"
        ? "bg-amber-100 text-amber-900"
        : "bg-slate-200 text-slate-800";
  return (
    <Form method="post" className="contents">
      <input type="hidden" name="csrf" value={csrf} />
      <input type="hidden" name="productId" value={product.id} />
      <select
        name="status"
        value={status}
        aria-label={`Status for ${product.name}`}
        disabled={busy}
        onChange={(e) => setStatus(e.target.value)}
        className={`select min-h-11 max-w-36 rounded-xl border-0 font-semibold text-xs shadow-none ${color}`}
      >
        <Options />
      </select>
      <div className="flex justify-end gap-2">
        {status !== product.status ? (
          <>
            <button
              type="button"
              aria-label="Cancel status change"
              title="Cancel"
              disabled={busy}
              className="btn btn-ghost size-11 rounded-xl border-base-300 px-0"
              onClick={() => setStatus(product.status)}
            >
              <X aria-hidden size={17} />
            </button>
            <button
              type="submit"
              aria-label={`Save status for ${product.name}`}
              title="Save status"
              disabled={busy}
              className={`${primary} size-11 px-0`}
            >
              <Check aria-hidden size={17} />
            </button>
          </>
        ) : (
          <>
            <Link
              className="btn btn-ghost size-11 rounded-xl border-base-300 px-0"
              aria-label={`Duplicate ${product.name}`}
              title="Duplicate product"
              to={productsUrl(filters, { edit: "new", copy: product.id })}
            >
              <Copy aria-hidden size={17} />
            </Link>
            <Link
              className="btn btn-ghost size-11 rounded-xl border-base-300 px-0"
              aria-label={`Edit ${product.name}`}
              title="Edit product"
              to={productsUrl(filters, { edit: product.id })}
            >
              <Pencil aria-hidden size={17} />
            </Link>
          </>
        )}
      </div>
    </Form>
  );
}

export function ProductList({
  search,
  status,
  page,
  products,
  total,
  limit,
  saved,
  error,
}: ListProps & { error?: string }) {
  const filters = { search, status, page };
  const url = (next: number) => productsUrl({ ...filters, page: next });
  return (
    <section className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-bold text-3xl tracking-tight">Products</h1>
          <p className="text-base-content/75">
            {total} {total === 1 ? "product" : "products"}
          </p>
        </div>
        <Link className={primary} to={productsUrl(filters, { edit: "new" })}>
          <Plus aria-hidden size={18} /> Add product
        </Link>
      </div>
      {error && (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      )}
      {saved && !error && (
        <output className="alert alert-success">
          Product saved.{" "}
          <Link className="link" to={productsUrl(filters, { edit: saved })}>
            View product
          </Link>
        </output>
      )}
      <div className="overflow-hidden rounded-xl border border-base-300 bg-base-100">
        <Form
          key={JSON.stringify([search, status])}
          method="get"
          className="grid grid-cols-2 items-end gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_11rem_auto]"
        >
          <label className="col-span-full grid min-w-0 gap-1 font-medium text-sm sm:col-span-1">
            Filter catalog
            <span className="input min-h-11 w-full rounded-xl border border-base-content/40 shadow-none">
              <Search aria-hidden size={17} />
              <input
                className="min-w-0 grow"
                type="search"
                name="search"
                maxLength={100}
                defaultValue={search}
                placeholder="Name, SKU or category"
              />
            </span>
          </label>
          <label className="grid min-w-0 gap-1 font-medium text-sm">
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
          <div className="flex flex-wrap gap-1">
            <button
              type="submit"
              className="btn min-h-11 flex-1 rounded-xl px-2"
            >
              Apply
            </button>
            <Link
              to="/admin/products"
              className="btn btn-ghost min-h-11 rounded-xl px-2"
            >
              Reset
            </Link>
          </div>
        </Form>
        <div
          aria-hidden
          className={`${columns} hidden bg-base-200 px-4 py-3 font-semibold text-base-content/75 text-xs uppercase tracking-wide lg:grid`}
        >
          <span>Product</span>
          <span>Category</span>
          <span>Price</span>
          <span>Status</span>
          <span className="text-center">Actions</span>
        </div>
        <ul className="divide-y divide-base-300 border-base-300 border-t">
          {products.map((p) => (
            <li
              key={p.id}
              className={`${columns} grid grid-cols-[minmax(0,1fr)_auto] p-4 text-sm hover:bg-base-200/40`}
            >
              <div className="col-span-full flex min-w-0 items-center gap-3 lg:col-span-1">
                <Thumbnail key={p.imageUrl} src={p.imageUrl} />
                <div className="min-w-0">
                  <h2 className="wrap-anywhere font-semibold text-base">
                    {p.name}
                  </h2>
                  <p className="wrap-anywhere text-base-content/70 text-xs">
                    {p.sku}
                  </p>
                </div>
              </div>
              <p className="wrap-anywhere text-base-content/80">{p.category}</p>
              <p className="font-semibold tabular-nums">
                {money.format(p.estimatedPrice)}
              </p>
              <ProductActions key={p.status} product={p} filters={filters} />
            </li>
          ))}
        </ul>
        {!products.length && (
          <p className="p-8 text-center">No products found.</p>
        )}
      </div>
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
  copying,
  filters,
  error,
}: {
  product: ProductDto | null;
  copying: boolean;
  filters: ProductFilters;
  error?: string;
}) {
  const csrf = useAuthenticityToken();
  const busy = useNavigation().state !== "idle";
  return (
    <section className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6 lg:p-8">
      <Link
        className="inline-flex min-h-11 items-center gap-2 font-medium hover:underline"
        to={productsUrl(filters)}
      >
        <ArrowLeft aria-hidden size={17} /> All products
      </Link>
      <h1 className="font-bold text-3xl tracking-tight">
        {copying
          ? "Duplicate product"
          : product
            ? "Edit product"
            : "Add product"}
      </h1>
      {copying ? (
        <p className="wrap-anywhere text-base-content/75">
          Review this copy of {product?.name} before saving. It will get its own
          SKU.
        </p>
      ) : (
        product && (
          <p className="wrap-anywhere text-base-content/70 text-sm">
            SKU {product.sku}
          </p>
        )
      )}
      <Form
        method="post"
        className="grid items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
        aria-busy={busy}
      >
        <input type="hidden" name="csrf" value={csrf} />
        <div className="grid min-w-0 gap-4 rounded-xl border border-base-300 bg-base-100 p-4 sm:p-5">
          <h2 className="font-semibold text-lg">Product details</h2>
          <label className="grid min-w-0 gap-1 font-medium text-sm">
            Name
            <input
              name="name"
              className="input min-h-11 w-full rounded-xl border border-base-content/50 shadow-none"
              required
              maxLength={100}
              defaultValue={
                copying
                  ? `Copy of ${product?.name}`.slice(0, 100)
                  : product?.name
              }
            />
          </label>
          <label className="grid min-w-0 gap-1 font-medium text-sm">
            Description
            <textarea
              name="description"
              className="textarea min-h-40 w-full rounded-xl border border-base-content/50 shadow-none"
              maxLength={5000}
              defaultValue={product?.description ?? ""}
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 font-medium text-sm">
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
            <label className="grid min-w-0 gap-1 font-medium text-sm">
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
        </div>
        <div className="grid min-w-0 gap-4 rounded-xl border border-base-300 bg-base-100 p-4 sm:p-5">
          <h2 className="font-semibold text-lg">Storefront</h2>
          <label className="grid min-w-0 gap-1 font-medium text-sm">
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
          <label className="grid min-w-0 gap-1 font-medium text-sm">
            Status
            <select
              className="select min-h-11 w-full rounded-xl border border-base-content/50 shadow-none"
              name="status"
              defaultValue={
                copying ? "Unavailable" : (product?.status ?? "Unavailable")
              }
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
              className="btn btn-ghost min-h-11 rounded-xl px-2"
              to={productsUrl(filters)}
            >
              Cancel
            </Link>
            <button className={primary} type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save product"}
            </button>
          </div>
        </div>
      </Form>
    </section>
  );
}
