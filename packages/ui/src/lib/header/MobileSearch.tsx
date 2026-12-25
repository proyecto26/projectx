import { Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Form, Link, useMatch, useSearchParams } from "react-router";
import { PhotoSearchButton } from "./PhotoSearchButton";

type Match = { id: number; name: string };

async function catalogMatches(params: URLSearchParams, signal: AbortSignal) {
  const response = await fetch(`/catalog-search?suggest=1&${params}`, {
    signal,
  });
  if (!response.ok) throw new Error("Search unavailable");
  const { products }: { products: Match[] } = await response.json();
  return products.slice(0, 4);
}

export function MobileSearch({
  compact = false,
  placeholder = "Search products",
  lookup = catalogMatches,
}: {
  compact?: boolean;
  placeholder?: string;
  lookup?: typeof catalogMatches;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [params] = useSearchParams();
  const catalog = useMatch("/marketplace");
  const initial = catalog ? (params.get("search") ?? "") : "";
  const category = catalog && params.get("category");
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const [matches, setMatches] = useState<Match[] | "error" | null>(null);
  const query = value.trim();

  useEffect(() => {
    if (!open) return;
    const modal = dialog.current;
    const desktop = window.matchMedia("(min-width: 48rem)");
    const close = () => modal?.close();
    desktop.addEventListener("change", close);
    return () => {
      desktop.removeEventListener("change", close);
      close();
    };
  }, [open]);

  useEffect(() => {
    if (!open || !query) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const search = new URLSearchParams({ search: query });
      if (category) search.set("category", category);
      try {
        const results = await lookup(search, controller.signal);
        if (!controller.signal.aborted) setMatches(results);
      } catch {
        if (!controller.signal.aborted) setMatches("error");
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, category, lookup]);

  return (
    <>
      <button
        type="button"
        ref={trigger}
        aria-label="Open search"
        aria-haspopup="dialog"
        onClick={() => {
          setValue(initial);
          setMatches(null);
          setOpen(true);
          dialog.current?.showModal();
          field.current?.focus({ preventScroll: true });
        }}
        className={
          compact
            ? "grid size-11 place-items-center rounded-full hover:bg-(--muted) md:hidden"
            : "order-last flex h-11 w-full items-center gap-2 rounded-xl border border-(--input-border) bg-(--muted) px-4 text-(--muted-foreground) md:hidden"
        }
      >
        <Search size={20} aria-hidden />
        {!compact && <span className="truncate">{initial || placeholder}</span>}
      </button>
      <dialog
        data-mobile-search=""
        ref={dialog}
        aria-label="Search products"
        onClose={() => {
          setOpen(false);
          trigger.current?.focus({ preventScroll: true });
        }}
        className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-transparent p-0 text-(--foreground) backdrop:bg-transparent"
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label="Dismiss search"
          className="absolute inset-0 w-full touch-none"
          onClick={() => dialog.current?.close()}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-[calc(3.75rem+env(safe-area-inset-top))] bottom-0 bg-black/35 dark:bg-black/50"
        />
        <Form
          action="/marketplace"
          method="get"
          role="search"
          onSubmit={() => dialog.current?.close()}
          className="relative mt-[calc(3.75rem+env(safe-area-inset-top))] max-h-[55dvh] overflow-y-auto overscroll-contain border-(--border) border-y bg-(--background) px-4 py-3 shadow-lg"
        >
          {category && <input type="hidden" name="category" value={category} />}
          <div className="flex items-center gap-2">
            <div className="flex min-w-0 flex-1 items-center rounded-xl border border-(--input-border) bg-(--muted) focus-within:ring-(--primary) focus-within:ring-2">
              <button
                type="submit"
                aria-label="Search"
                className="grid size-11 shrink-0 place-items-center text-(--primary)"
              >
                <Search size={20} />
              </button>
              <input
                ref={field}
                onKeyDown={(event) => {
                  if (
                    event.key === "Escape" &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    dialog.current?.close();
                  }
                }}
                value={value}
                onChange={(event) => {
                  if (event.target.value.trim() !== query) setMatches(null);
                  setValue(event.target.value);
                }}
                type="search"
                name="search"
                enterKeyHint="search"
                aria-label="Search products"
                placeholder={placeholder}
                className="h-11 min-w-0 flex-1 border-0 bg-transparent pr-3 text-base placeholder:text-(--muted-foreground) focus:shadow-none! focus:outline-none! focus:ring-0!"
              />
              <PhotoSearchButton onPick={() => dialog.current?.close()} />
            </div>
            <button
              type="button"
              aria-label="Close search"
              onClick={() => dialog.current?.close()}
              className="grid size-11 place-items-center rounded-full hover:bg-(--muted)"
            >
              <X size={22} />
            </button>
          </div>
          {query && (
            <div className="mt-2 text-sm">
              <output className="text-(--muted-foreground)">
                {matches === null
                  ? "Searching…"
                  : matches === "error"
                    ? "Suggestions unavailable"
                    : !matches.length
                      ? "No matching products"
                      : "Suggested products"}
              </output>
              {Array.isArray(matches) &&
                matches.map((product) => (
                  <Link
                    key={product.id}
                    to={`/product/${product.id}`}
                    onClick={() => dialog.current?.close()}
                    className="flex min-h-11 items-center gap-3 rounded-lg px-2 hover:bg-(--muted)"
                  >
                    <Search aria-hidden size={16} />
                    <span className="truncate">{product.name}</span>
                  </Link>
                ))}
              <button
                type="submit"
                className="block min-h-11 w-full truncate border-(--border) border-t text-left font-semibold text-(--primary)"
              >
                Search for “{query}”
              </button>
            </div>
          )}
        </Form>
      </dialog>
    </>
  );
}
