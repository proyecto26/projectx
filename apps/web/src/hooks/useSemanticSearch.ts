import { useRouteLoaderData } from "react-router";
import type { loader } from "@/root";

/** Limits of search by photo. Null hides it and similar products. */
export const useSemanticSearch = () =>
  useRouteLoaderData<typeof loader>("root")?.semanticSearch ?? null;
