import { isRouteErrorResponse, useLocation, useRouteError } from "react-router";

export function BuyerReadError() {
  const { pathname, search } = useLocation();
  const error = useRouteError();
  const missing = isRouteErrorResponse(error) && error.status === 404;
  return (
    <section className="mx-auto max-w-sm py-16 text-center">
      <h1 className="font-bold text-2xl">
        {missing ? "Product not found" : "Couldn’t load this page"}
      </h1>
      {!missing && (
        <>
          <p className="my-4">Check your connection and try again.</p>
          <a
            className="inline-block rounded-xl bg-teal-700 px-8 py-3 font-semibold text-white"
            href={pathname + search}
          >
            Try again
          </a>
        </>
      )}
      <a className="mt-6 block py-3 underline" href="/marketplace">
        Back to catalog
      </a>
    </section>
  );
}
