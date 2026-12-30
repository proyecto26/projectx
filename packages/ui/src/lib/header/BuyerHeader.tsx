import { Menu, MenuButton, MenuItem, MenuItems } from "@headlessui/react";
import { ArrowRight, Layers, Moon, Search, Sun, UserRound } from "lucide-react";
import { use, useEffect, useRef, useState } from "react";
import {
  Form,
  Link,
  useLocation,
  useMatch,
  useSearchParams,
} from "react-router";
import { saveCookie } from "../../utils";
import { ShoppingCartDrawer } from "../drawers";
import { accountLinks } from "../navigation/store";
import { MobileSearch } from "./MobileSearch";
import {
  isPageLink,
  PageSearchContext,
  PhotoSearchButton,
} from "./PhotoSearchButton";

export function BuyerHeader({
  signedIn,
  isAdmin,
  title = "ProjectX",
  logoImgSrc,
}: {
  signedIn?: boolean;
  isAdmin?: boolean;
  title?: string;
  logoImgSrc?: string;
}) {
  const { pathname } = useLocation();
  const compact = useMatch("/profile");

  const [params] = useSearchParams();
  const field = useRef<HTMLInputElement>(null);
  const searchPage = use(PageSearchContext);
  const [link, setLink] = useState(false);
  // Before hydration a native GET would put a pasted link in browser history.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const catalog = useMatch("/marketplace");
  const search = catalog ? (params.get("search") ?? "") : "";
  const category = catalog && params.get("category");
  function toggle() {
    const root = document.documentElement;
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    saveCookie("theme", next);
  }
  return (
    <header className="relative border-(--border) border-b pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex max-w-[1280px] flex-wrap items-center gap-1 px-4 py-2 md:gap-4 md:py-4">
        <Link
          to="/marketplace"
          className={`mr-auto flex min-h-11 min-w-0 max-w-[calc(100%_-_9rem)] items-center gap-1 font-extrabold text-xl tracking-tight md:max-w-56 ${compact ? "max-md:max-w-[calc(100%_-_12rem)]" : "md:mr-6"}`}
        >
          {logoImgSrc ? (
            <img
              src={logoImgSrc}
              alt=""
              width="24"
              height="24"
              className="size-6 shrink-0 object-contain"
            />
          ) : (
            <Layers
              className={
                compact
                  ? "hidden shrink-0 text-(--primary) min-[360px]:block"
                  : "shrink-0 text-(--primary)"
              }
            />
          )}
          <span className="truncate">{title}</span>
        </Link>
        {!compact && (
          <Form
            role="search"
            method="get"
            action="/marketplace"
            onSubmit={(event) => {
              const value = field.current?.value.trim();
              if (!value || !isPageLink(value)) return;
              event.preventDefault();
              if (!searchPage) return;
              field.current.value = "";
              setLink(false);
              searchPage(value);
            }}
            className="relative mx-auto hidden max-w-xl flex-1 md:block"
          >
            {category && (
              <input type="hidden" name="category" value={category} />
            )}
            <Search
              size={19}
              aria-hidden
              className="absolute top-3.5 left-4 text-(--muted-foreground)"
            />
            <input
              ref={field}
              key={search}
              defaultValue={search}
              type="search"
              disabled={!!searchPage && !hydrated}
              name={link ? undefined : "search"}
              autoComplete={searchPage ? "off" : undefined}
              spellCheck={searchPage ? false : undefined}
              onChange={(event) => setLink(isPageLink(event.target.value))}
              pattern={link && !searchPage ? "(?!)" : undefined}
              title={
                link && !searchPage
                  ? "Product link search is unavailable."
                  : undefined
              }
              aria-label="Search products"
              placeholder={
                searchPage
                  ? "Search or paste a product link"
                  : "Search products"
              }
              className="h-11 w-full rounded-xl border border-(--input-border) bg-(--muted) pr-4 pl-11 placeholder:text-(--muted-foreground) has-[~a]:pr-12 has-[~button]:pr-12"
            />
            {link && searchPage ? (
              <button
                type="submit"
                aria-label="Search by product link"
                className="absolute top-0 right-0 grid size-11 place-items-center rounded-xl text-(--primary)"
              >
                <ArrowRight size={20} aria-hidden />
              </button>
            ) : (
              <PhotoSearchButton
                getSearch={() => (link ? undefined : field.current?.value)}
                className="absolute top-0 right-0 grid size-11 place-items-center rounded-xl text-(--primary)"
              />
            )}
          </Form>
        )}
        <MobileSearch key={pathname} compact={!!compact} desktop={!!compact} />
        <button
          type="button"
          onClick={toggle}
          aria-label="Toggle theme"
          className="grid size-11 place-items-center rounded-full hover:bg-(--muted)"
        >
          <Moon size={21} className="dark:hidden" />
          <Sun size={21} className="hidden dark:block" />
        </button>
        {signedIn ? (
          <Menu as="div" className="relative">
            <MenuButton
              aria-label="Account"
              className="grid size-11 place-items-center"
            >
              <UserRound size={21} />
            </MenuButton>
            <MenuItems className="absolute right-0 z-30 grid w-48 rounded-lg border border-(--border) bg-(--background) p-2 shadow-lg">
              {[
                ...accountLinks(isAdmin),
                { href: "/logout", title: "Sign out" },
              ].map(({ href, title }) => (
                <MenuItem key={href}>
                  <Link className="p-3 data-focus:bg-(--accent)" to={href}>
                    {title}
                  </Link>
                </MenuItem>
              ))}
            </MenuItems>
          </Menu>
        ) : (
          <Link
            aria-label="Log in"
            to="/login"
            reloadDocument
            discover="none"
            className="flex min-h-11 min-w-11 items-center justify-center gap-2 font-semibold text-sm"
          >
            <UserRound size={21} />
            <span className="hidden lg:inline">Log in</span>
          </Link>
        )}
        <ShoppingCartDrawer />
      </div>
    </header>
  );
}
