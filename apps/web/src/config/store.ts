import { type MetaFunction, useRouteLoaderData } from "react-router";
import invariant from "tiny-invariant";
import type { loader } from "@/root";

export function useStore() {
  const store = useRouteLoaderData<typeof loader>("root")?.store;
  invariant(store, "Store settings unavailable");
  return store;
}

export function storeMeta(
  title: string,
  description?: string,
): MetaFunction<unknown, { root: typeof loader }> {
  return ({ matches }) => {
    const name = matches.find((match) => match.id === "root")?.loaderData?.store
      .name;
    return [
      { title: name ? `${name} - ${title}` : title },
      ...(description ? [{ name: "description", content: description }] : []),
    ];
  };
}
