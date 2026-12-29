import { SlidersHorizontal, X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import {
  Link,
  useLocation,
  useNavigation,
  useSearchParams,
} from "react-router";
import type { CatalogProduct } from "@/types/catalog";
import { BuyerProduct } from "./BuyerProduct";

export type CatalogProps = {
  /** The search or the category by default */
  title?: string;
  /** What the products are compared with, for searches by photo or product */
  subject?: ReactNode;
  /** Nothing was searched, and `subject` says what to do */
  waiting?: boolean;
  loadingText?: string;
  /** Title of an answer without products */
  emptyText?: string;
  products: CatalogProduct[];
  categories: string[];
  failed: boolean;
  failure?: string;
  loading: boolean;
  /** Without it, trying again wouldn't help */
  retry?: () => void;
  more: boolean;
  /** The last "show more" failed; what was loaded is still good */
  moreFailed: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  total: number;
  /** More products than `total` may match */
  totalIsCapped?: boolean;
  /** Products are ordered by likeness, and `total` doesn't count matches */
  ranked?: boolean;
  suggestionsOnly?: boolean;
  /** Search answered without its ranking */
  degraded?: boolean;
  degradedText?: string;
};

/** A list this short came in one page, and its total says it all */
const PAGE_SIZE = 12;

export function MarketplacePage({
  title,
  subject,
  waiting,
  emptyText = "No products found",
  loadingText = "Loading products…",
  products,
  categories,
  failed,
  failure = "Couldn’t load products.",
  loading,
  retry,
  more,
  moreFailed,
  loadingMore,
  loadMore,
  total,
  totalIsCapped,
  ranked,
  suggestionsOnly,
  degraded,
  degradedText = "Search is limited right now, so some matches may be missing.",
}: CatalogProps) {
  const [params, setParams] = useSearchParams();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const progress = useRef<HTMLOutputElement>(null);
  const askedForMore = useRef(false);
  const category = params.get("category") || "";
  const query = params.get("search")?.trim();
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
  // The button leaves with the last page, and would take the focus with it
  useEffect(() => {
    if (more || !askedForMore.current) return;
    askedForMore.current = false;
    if (document.activeElement === document.body)
      progress.current?.focus({ preventScroll: true });
  }, [more]);
  const { key: visit, state } = useLocation();
  const focusResults = state?.focusResults === true;
  // Picking or removing a photo leaves its button behind
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per visit
  useEffect(() => {
    if (focusResults) heading.current?.focus({ preventScroll: true });
  }, [visit, focusResults]);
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
  const count = `${total}${totalIsCapped ? "+" : ""}`;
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
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 md:mb-6">
        <div className="flex w-full min-w-0 items-baseline justify-between gap-3 md:w-auto md:flex-1 md:justify-start">
          <h1
            ref={heading}
            tabIndex={-1}
            className="font-extrabold text-2xl tracking-tight outline-none! [overflow-wrap:anywhere] md:text-3xl"
          >
            {title ??
              (query
                ? "Results for “" + query + "”"
                : category || "All products")}
          </h1>
          <output className="shrink-0 text-(--muted-foreground) text-sm">
            {!failed &&
              !pending &&
              !waiting &&
              !ranked &&
              `${count} ${total === 1 ? "item" : "items"}`}
          </output>
        </div>
        <button
          type="button"
          onClick={() => dialog.current?.showModal()}
          className="flex min-h-11 items-center justify-center gap-2 rounded-lg border border-(--input-border) px-3 font-semibold text-sm lg:hidden"
        >
          <SlidersHorizontal size={17} />
          Filters{category ? " (1)" : ""}
        </button>
        <select
          aria-label="Sort loaded products"
          value={sort}
          onChange={(e) => change("sort", e.target.value)}
          className="min-h-11 max-w-full rounded-lg border border-(--input-border) bg-(--background) pr-8 pl-2 text-center text-sm [text-align-last:center]"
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
      {subject}
      <div className="grid gap-8 lg:grid-cols-[210px_minmax(0,1fr)]">
        <aside className="hidden lg:block">
          <h2 className="mb-3 font-bold">Categories</h2>
          {filters}
        </aside>
        <section aria-label="Products" aria-busy={pending} className="min-w-0">
          {pending ? (
            <output>{loadingText}</output>
          ) : (
            <>
              {failed && (
                <div role="alert" className="mb-4">
                  {failure}{" "}
                  {retry && (
                    <button
                      type="button"
                      className="min-h-11 font-bold underline"
                      onClick={retry}
                    >
                      Try again
                    </button>
                  )}
                </div>
              )}
              {suggestionsOnly && !failed && !waiting && visible.length > 0 && (
                <output className="mb-4 block rounded-lg bg-(--muted) px-3 py-3 text-sm">
                  No close match. These products look similar.
                </output>
              )}
              {degraded && !failed && (
                <div className="mb-4 flex flex-wrap items-center gap-x-3 rounded-lg bg-(--muted) px-3 py-1 text-sm">
                  <output>{degradedText}</output>
                  <button
                    type="button"
                    className="min-h-11 font-bold underline"
                    aria-disabled={loadingMore}
                    onClick={() => {
                      if (loadingMore) return;
                      // This notice goes away when search is back
                      heading.current?.focus({ preventScroll: true });
                      retry?.();
                    }}
                  >
                    {loadingMore ? "Searching…" : "Try again"}
                  </button>
                </div>
              )}
              {!failed && !waiting && !visible.length && !more && (
                <div className="py-16 text-center">
                  <h2 className="mb-4 font-bold text-xl">{emptyText}</h2>
                  {(query || subject) && category && (
                    <button
                      type="button"
                      className="mx-auto mb-2 block min-h-11 text-(--primary) underline"
                      onClick={() => change("category", "")}
                    >
                      Search all categories
                    </button>
                  )}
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
              <div className="mt-8 text-center text-sm">
                <output ref={progress} tabIndex={-1}>
                  {more && !ranked
                    ? `Showing ${visible.length} of ${count} products`
                    : (more || visible.length > PAGE_SIZE) &&
                      (more || totalIsCapped
                        ? `Showing the best ${visible.length} matches`
                        : `Showing all ${visible.length} products`)}
                </output>
                {moreFailed && <p role="alert">Couldn’t load more products.</p>}
                {more && (
                  <button
                    className="mx-auto mt-3 block min-h-11 rounded-xl border border-(--primary) px-8 font-semibold text-(--primary) text-base"
                    type="button"
                    // Not `disabled`, which would drop the keyboard focus
                    aria-disabled={loadingMore}
                    onClick={() => {
                      if (loadingMore) return;
                      askedForMore.current = true;
                      loadMore();
                    }}
                  >
                    {loadingMore
                      ? "Loading…"
                      : moreFailed
                        ? "Try again"
                        : "Show more products"}
                  </button>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </>
  );
}
