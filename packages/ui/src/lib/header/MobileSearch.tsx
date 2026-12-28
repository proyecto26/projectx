import { Search, X } from "lucide-react";
import { use, useCallback, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Form, Link, useMatch, useSearchParams } from "react-router";
import {
  isPageLink,
  PageSearchContext,
  PhotoSearchButton,
} from "./PhotoSearchButton";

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
  desktop = false,
  placeholder = "Search products",
  lookup = catalogMatches,
}: {
  compact?: boolean;
  desktop?: boolean;
  placeholder?: string;
  lookup?: typeof catalogMatches;
}) {
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [params] = useSearchParams();
  const catalog = useMatch("/marketplace");
  const initial = catalog ? (params.get("search") ?? "") : "";
  const category = catalog && params.get("category");
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const [matches, setMatches] = useState<Match[] | "error" | null>(null);
  const searchPage = use(PageSearchContext);
  const link = isPageLink(value);
  const query = link ? "" : value.trim();
  const suggest =
    query && !(searchPage && "https".startsWith(query.toLowerCase()));

  const dismiss = useCallback(() => {
    flushSync(() => {
      setValue((current) => (isPageLink(current) ? "" : current));
      setOpen(false);
    });
    trigger.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!open) return;
    const header = trigger.current?.closest("header");
    const content = header?.parentElement?.querySelectorAll<HTMLElement>(
      ":scope > :is(main, footer):not([inert])",
    );
    content?.forEach((node) => {
      node.inert = true;
    });
    const media = window.matchMedia("(min-width: 48rem)");
    const resize = () => {
      if (!desktop && media.matches) setOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        dismiss();
      }
    };
    document.addEventListener("keydown", handleEscape);
    media.addEventListener("change", resize);
    return () => {
      content?.forEach((node) => {
        node.inert = false;
      });
      document.removeEventListener("keydown", handleEscape);
      media.removeEventListener("change", resize);
    };
  }, [open, desktop, dismiss]);

  useEffect(() => {
    if (!open || !suggest) return;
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
  }, [open, query, category, lookup, suggest]);

  return (
    <>
      <button
        type="button"
        ref={trigger}
        aria-label="Open search"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          if (open) return dismiss();
          setValue(initial);
          setMatches(null);
          flushSync(() => setOpen(true));
          field.current?.focus({ preventScroll: true });
        }}
        className={
          compact
            ? `grid size-11 place-items-center rounded-full hover:bg-(--muted) ${desktop ? "" : "md:hidden"}`
            : `order-last ${open ? "hidden" : "flex"} h-11 w-full items-center gap-2 rounded-xl border border-(--input-border) bg-(--muted) px-4 text-(--muted-foreground) md:hidden`
        }
      >
        <Search size={20} aria-hidden />
        {!compact && (
          <span className="truncate">
            {initial ||
              (searchPage ? "Search or paste a product link" : placeholder)}
          </span>
        )}
      </button>
      <div
        id={panelId}
        data-mobile-search=""
        hidden={!open}
        className="absolute inset-x-0 top-full z-50 text-(--foreground)"
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label="Dismiss search"
          className="absolute inset-x-0 top-0 h-dvh w-full touch-none bg-black/35 dark:bg-black/50"
          onClick={dismiss}
        />
        <Form
          action="/marketplace"
          method="get"
          role="search"
          onSubmit={(event) => {
            if (link) {
              event.preventDefault();
              if (!searchPage) return;
              searchPage(value.trim());
            }
            dismiss();
          }}
          className="relative max-h-[55dvh] overflow-y-auto overscroll-contain border-(--border) border-y bg-(--background) px-4 py-3 shadow-lg"
        >
          {category && <input type="hidden" name="category" value={category} />}
          <div className="mx-auto max-w-3xl">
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
                  value={value}
                  onChange={(event) => {
                    if (event.target.value.trim() !== query) setMatches(null);
                    setValue(event.target.value);
                  }}
                  type="search"
                  name={link ? undefined : "search"}
                  pattern={link && !searchPage ? "(?!)" : undefined}
                  title={
                    link && !searchPage
                      ? "Product link search is unavailable."
                      : undefined
                  }
                  autoComplete={searchPage ? "off" : undefined}
                  spellCheck={searchPage ? false : undefined}
                  enterKeyHint="search"
                  aria-label="Search products"
                  placeholder={
                    searchPage ? "Search or paste a link" : placeholder
                  }
                  className="h-11 min-w-0 flex-1 border-0 bg-transparent pr-3 text-base placeholder:text-(--muted-foreground) focus:shadow-none! focus:outline-none! focus:ring-0!"
                />
                {!link && (
                  <PhotoSearchButton onPick={dismiss} getSearch={() => query} />
                )}
              </div>
              <button
                type="button"
                aria-label="Close search"
                onClick={dismiss}
                className="grid size-11 place-items-center rounded-full hover:bg-(--muted)"
              >
                <X size={22} />
              </button>
            </div>
            {suggest && (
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
                      onClick={dismiss}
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
          </div>
        </Form>
      </div>
    </>
  );
}
