export type ProductFilters = { search: string; status: string; page: number };

/** The catalog list or its editor, with the filters someone came from. */
export function productsUrl(
  { search, status, page }: ProductFilters,
  extra: { edit?: number | "new"; saved?: number; copy?: number } = {},
) {
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (status) params.set("status", status);
  if (page > 1) params.set("page", String(page));
  for (const [key, value] of Object.entries(extra))
    params.set(key, String(value));
  return `/admin/products${params.size ? `?${params}` : ""}`;
}
