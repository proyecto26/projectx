import {
  data,
  isRouteErrorResponse,
  Link,
  redirect,
  useRouteError,
} from "react-router";
import { z } from "zod";
import { storeMeta } from "@/config/store";
import { csrf } from "@/cookies/session.server";
import { ProductEditor, ProductList } from "@/pages/admin/Products";
import { productsUrl } from "@/pages/admin/productsUrl";
import { adminProducts } from "@/services/admin-products.server";
import type { Route } from "./+types/products";

export const meta = storeMeta("Manage products");

const status = z.enum(["Available", "Unavailable", "Discontinued"]);
const id = z.coerce.number().int().positive().max(2147483647);
const querySchema = z
  .object({
    search: z.string().trim().max(100).default(""),
    status: z.union([status, z.literal("")]).default(""),
    page: id.max(1000000).default(1),
    edit: z.union([z.literal("new"), id]).optional(),
    saved: id.optional(),
    copy: id.optional(),
  })
  .refine(({ copy, edit }) => !copy || edit === "new");

export async function loader({ request, url }: Route.LoaderArgs) {
  const api = await adminProducts(request);
  const result = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!result.success) throw new Response(null, { status: 400 });
  const { edit, copy, page, search, status, saved } = result.data;
  if (edit)
    return {
      mode: "editor" as const,
      product:
        edit === "new"
          ? copy
            ? await api.load(copy)
            : null
          : await api.load(edit),
      copying: Boolean(copy),
      filters: { search, status, page },
    };
  const list = await api.list({
    page,
    search: search || undefined,
    status: status || undefined,
  });
  return { mode: "list" as const, search, status, page, saved, ...list };
}

const fields = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(5000),
  estimatedPrice: z
    .string()
    .regex(/^\d{1,8}(?:\.\d{1,2})?$/)
    .transform(Number)
    .pipe(z.number().positive()),
  category: z.string().trim().min(1).max(100),
  imageUrl: z.string().trim().max(2048),
  status,
});

export async function action({ request, url }: Route.ActionArgs) {
  const api = await adminProducts(request);
  const form = await request.formData();
  try {
    await csrf.validate(form, request.headers);
  } catch {
    return data(
      { error: "Your form expired. Reload and try again." },
      { status: 403 },
    );
  }
  const params = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!params.success) throw new Response(null, { status: 400 });
  if (!params.data.edit) {
    const update = z
      .object({ productId: id, status })
      .safeParse(Object.fromEntries(form));
    if (!update.success) throw new Response(null, { status: 400 });
    try {
      const saved = await api.changeStatus(
        update.data.productId,
        update.data.status,
      );
      return redirect(productsUrl(params.data, { saved: saved.id }), {
        status: 303,
      });
    } catch (error) {
      if (error instanceof Response && [400, 502].includes(error.status))
        return data(
          {
            error:
              "We could not confirm the status change. Reload the catalog before retrying.",
          },
          { status: error.status },
        );
      throw error;
    }
  }
  const parsed = fields.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return data(
      {
        error:
          "Check the product name, category and price. Enter a positive USD price with up to two decimals.",
      },
      { status: 400 },
    );
  const { edit } = params.data;
  try {
    const saved = await api.save(
      edit === "new" ? undefined : edit,
      parsed.data,
    );
    return redirect(productsUrl(params.data, { saved: saved.id }), {
      status: 303,
    });
  } catch (error) {
    if (error instanceof Response && error.status === 400)
      return data(
        {
          error:
            "Check the image URL. Use your public store bucket or a supported HTTPS image, or leave the field blank.",
        },
        { status: 400 },
      );
    if (error instanceof Response && error.status === 502)
      return data(
        {
          error:
            "We could not confirm the save. Check the catalog before retrying.",
        },
        { status: 502 },
      );
    throw error;
  }
}

export default function Products({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  return loaderData.mode === "editor" ? (
    <ProductEditor
      key={
        loaderData.copying
          ? `copy-${loaderData.product?.id}`
          : (loaderData.product?.id ?? "new")
      }
      copying={loaderData.copying}
      product={loaderData.product}
      filters={loaderData.filters}
      error={actionData?.error}
    />
  ) : (
    <ProductList {...loaderData} error={actionData?.error} />
  );
}
export function ErrorBoundary() {
  const error = useRouteError();
  const code = isRouteErrorResponse(error) ? error.status : 500;
  return (
    <section className="mx-auto max-w-lg space-y-4 p-6" role="alert">
      <h1 className="font-bold text-2xl">
        {code === 403
          ? "Administrator access required"
          : code === 404
            ? "Product not found"
            : code === 400
              ? "Invalid product filters"
              : "Catalog unavailable"}
      </h1>
      <Link
        className="btn min-h-11"
        to={code === 403 ? "/" : "/admin/products"}
      >
        {code === 403 ? "Return home" : "Back to products"}
      </Link>
    </section>
  );
}
