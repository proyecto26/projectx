import { Menu, MenuButton, MenuItem, MenuItems } from "@headlessui/react";
import { Layers, Moon, Search, Sun, UserRound, X } from "lucide-react";
import { useRef } from "react";
import { Form, Link, useMatch, useSearchParams } from "react-router";
import { saveCookie } from "../../utils";
import { ShoppingCartDrawer } from "../drawers";

export function BuyerHeader({ signedIn }: { signedIn?: boolean }) {
  const compact = useMatch("/profile");
  const dialog = useRef<HTMLDialogElement>(null);
  const [params] = useSearchParams();
  const search = useMatch("/marketplace") ? (params.get("search") ?? "") : "";
  function toggle() {
    const root = document.documentElement;
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    saveCookie("theme", next);
  }
  return (
    <header className="border-(--border) border-b pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex max-w-[1280px] flex-wrap items-center gap-1 px-4 py-2 md:gap-4 md:py-4">
        <Link
          to="/marketplace"
          className="mr-auto flex min-h-11 items-center gap-1 font-extrabold text-xl tracking-tight md:mr-6"
        >
          <Layers
            className={
              compact
                ? "hidden text-(--primary) min-[360px]:block"
                : "text-(--primary)"
            }
          />
          ProjectX
        </Link>
        <Form
          role="search"
          method="get"
          action="/marketplace"
          className={
            compact
              ? "relative mx-auto hidden max-w-xl flex-1 md:block"
              : "relative order-last w-full md:order-none md:mx-auto md:max-w-xl md:flex-1"
          }
        >
          <Search
            size={19}
            aria-hidden
            className="absolute top-3.5 left-4 text-(--muted-foreground)"
          />
          <input
            key={search}
            defaultValue={search}
            type="search"
            name="search"
            aria-label="Search products"
            placeholder="Search products"
            className="h-11 w-full rounded-xl border border-(--input-border) bg-(--muted) pr-4 pl-11 placeholder:text-(--muted-foreground)"
          />
        </Form>
        {compact && (
          <>
            <button
              type="button"
              aria-label="Open search"
              aria-haspopup="dialog"
              onClick={() => dialog.current?.showModal()}
              className="grid size-11 place-items-center rounded-full hover:bg-(--muted) md:hidden"
            >
              <Search size={21} />
            </button>
            <dialog
              ref={dialog}
              aria-labelledby="profile-search-title"
              className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-(--background) p-5 text-(--foreground) backdrop:bg-black/50"
            >
              <Form
                role="search"
                action="/marketplace"
                method="get"
                onSubmit={() => dialog.current?.close()}
              >
                <h2
                  id="profile-search-title"
                  className="mr-10 font-bold text-xl"
                >
                  Search products
                </h2>
                <input
                  type="search"
                  name="search"
                  required
                  aria-label="Search products"
                  className="mt-5 h-12 w-full rounded-xl border border-(--input-border) bg-(--muted) px-3"
                />
                <button
                  type="submit"
                  className="buyer-action mt-4 w-full rounded-xl font-semibold"
                >
                  Search
                </button>
              </Form>
              <button
                type="button"
                aria-label="Close search"
                onClick={() => dialog.current?.close()}
                className="absolute top-3 right-3 grid size-11 place-items-center"
              >
                <X size={20} />
              </button>
            </dialog>
          </>
        )}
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
                ["/profile", "Your profile"],
                ["/admin", "Admin dashboard"],
                ["/logout", "Sign out"],
              ].map(([to, label]) => (
                <MenuItem key={to}>
                  <Link className="p-3 data-focus:bg-(--accent)" to={to ?? "/"}>
                    {label}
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
