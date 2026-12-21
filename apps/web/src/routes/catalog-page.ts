import type { ProductDto } from "@projectx/models";
import axios from "axios";
import { productAPIUrl } from "@/config/app.config.server";
import type { Route } from "./+types/catalog-page";

// Keep the product service private. Only public catalog reads cross this route.
export async function loader({ url }: Route.LoaderArgs) {
  const page = Number(url.searchParams.get("page") ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000)
    throw new Response(null, { status: 400 });
  const category = url.searchParams.get("category");
  const search = url.searchParams.get("search");
  try {
    const { data } = await axios.get<{ products: ProductDto[]; total: number }>(
      productAPIUrl + "/product",
      { params: { category, search, page, limit: 12 }, timeout: 5000 },
    );
    return Response.json(data);
  } catch {
    throw new Response(null, { status: 502 });
  }
}
