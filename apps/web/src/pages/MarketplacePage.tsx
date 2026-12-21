import type { ProductDto } from "@projectx/models";
import { SlidersHorizontal, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link, useNavigation, useSearchParams } from "react-router";
import { BuyerProduct } from "./BuyerProduct";

type CatalogProps = {
  products: ProductDto[];
  categories: string[];
  failed: boolean;
  loading: boolean;
  retry: () => void;
  more: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  total: number;
};

export function MarketplacePage({
  products,
  categories,
  failed,
  loading,
  retry,
  more,
  loadingMore,
  loadMore,
  total,
}: CatalogProps) {
  const [params, setParams] = useSearchParams();
  const dialog = useRef<HTMLDialogElement>(null);
  const category = params.get("category") || "";
  const query = params.get("search");
  const sort = params.get("sort") || "";
  const navigation = useNavigation();
  const pending = loading || navigation.location?.pathname === "/marketplace";
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 1024px)");
    const dismiss = () => {
      if (wide.matches) dialog.current?.close();
    };
    wide.addEventListener("change", dismiss);
    return () => wide.removeEventListener("change", dismiss);
  }, []);
  function change(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  }
  const visible = [...products];
  if (sort === "asc" || sort === "desc")
    visible.sort(
      (a, b) =>
        (a.estimatedPrice - b.estimatedPrice) * (sort === "asc" ? 1 : -1),
    );
  const filters = (
    <div className="grid gap-1">
      {["", ...categories.filter(Boolean)].map((name) => (
        <button
          type="button"
          key={name}
          aria-pressed={name === category}
          className="min-h-11 rounded-lg px-3 text-left text-sm [overflow-wrap:anywhere] hover:bg-(--muted) aria-pressed:bg-(--accent) aria-pressed:font-bold aria-pressed:text-(--primary)"
          onClick={() => {
            dialog.current?.close();
            change("category", name);
          }}
        >
          {name || "All products"}
        </button>
      ))}
    </div>
  );
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3 md:mb-6">
        <div className="flex w-full min-w-0 items-baseline justify-between gap-3 md:w-auto md:flex-1 md:justify-start">
          <h1 className="font-extrabold text-2xl tracking-tight [overflow-wrap:anywhere] md:text-3xl">
            {query ? "Results for “" + query + "”" : category || "All products"}
          </h1>
          {!failed && !pending && (
            <span className="shrink-0 text-(--muted-foreground) text-sm">
              {total} {total === 1 ? "item" : "items"}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => dialog.current?.showModal()}
          className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg border border-(--input-border) px-2 font-semibold text-sm md:flex-none lg:hidden"
        >
          <SlidersHorizontal size={17} />
          Filters{category ? " (1)" : ""}
        </button>
        <select
          aria-label="Sort loaded products"
          value={sort}
          onChange={(e) => change("sort", e.target.value)}
          className="min-h-11 min-w-0 flex-[1.35] rounded-lg border border-(--input-border) bg-(--background) px-2 text-sm md:flex-none"
        >
          <option value="">Recommended</option>
          <option value="asc">Price: low to high</option>
          <option value="desc">Price: high to low</option>
        </select>
      </div>
      <dialog
        ref={dialog}
        aria-labelledby="filters-title"
        className="buyer fixed inset-x-0 top-auto bottom-0 mx-auto max-h-[85dvh] w-full max-w-md rounded-t-2xl px-5 pb-[max(20px,env(safe-area-inset-bottom))] backdrop:bg-black/50"
      >
        <div className="sticky top-0 flex items-center justify-between bg-(--background) py-3">
          <h2 id="filters-title" className="font-bold text-xl">
            Categories
          </h2>
          <button
            type="button"
            aria-label="Close filters"
            className="grid size-11 place-items-center"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </div>
        {filters}
      </dialog>
      <div className="grid gap-8 lg:grid-cols-[210px_minmax(0,1fr)]">
        <aside className="hidden lg:block">
          <h2 className="mb-3 font-bold">Categories</h2>
          {filters}
        </aside>
        <section aria-label="Products" aria-busy={pending} className="min-w-0">
          {pending ? (
            <output>Loading products…</output>
          ) : (
            <>
              {failed && (
                <div role="alert" className="mb-4">
                  Couldn’t load products.{" "}
                  <button
                    type="button"
                    className="min-h-11 font-bold underline"
                    onClick={retry}
                  >
                    Try again
                  </button>
                </div>
              )}
              {!failed && !visible.length && (
                <div className="py-16 text-center">
                  <h2 className="mb-4 font-bold text-xl">No products found</h2>
                  <Link
                    to="/marketplace"
                    className="text-(--primary) underline"
                  >
                    View all products
                  </Link>
                </div>
              )}
              {sort && more && (
                <p className="mb-2 text-sm">
                  Sorted by price within loaded products.
                </p>
              )}
              <div className="grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 md:gap-6 xl:grid-cols-4">
                {visible.map((product) => (
                  <BuyerProduct key={product.id} product={product} />
                ))}
              </div>
              {more && (
                <button
                  className="mx-auto mt-8 block min-h-11 rounded-xl border border-(--primary) px-8 font-semibold text-(--primary)"
                  type="button"
                  disabled={loadingMore}
                  onClick={loadMore}
                >
                  {loadingMore ? "Loading…" : "Show more products"}
                </button>
              )}
            </>
          )}
        </section>
      </div>
    </>
  );
}
