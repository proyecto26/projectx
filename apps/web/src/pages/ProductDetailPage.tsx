import type { ProductDto } from "@projectx/models";
import { ArrowLeft, Images, Maximize2, Minus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useSemanticSearch } from "@/hooks/useSemanticSearch";
import { BuyerProduct, ProductImage, Purchase } from "./BuyerProduct";

export type ProductDetailPageProps = {
  product: ProductDto;
  relatedProducts: ProductDto[];
};

export function ProductDetailPage(props: ProductDetailPageProps) {
  return <Details key={props.product.id} {...props} />;
}
function Details({ product, relatedProducts }: ProductDetailPageProps) {
  const [quantity, setQuantity] = useState(1);
  // Restore only the draft count for this product after retrying a failed read.
  const key = "buyer:quantity:" + product.id;
  useEffect(() => {
    try {
      const saved = Number(sessionStorage.getItem(key));
      if (Number.isSafeInteger(saved) && saved > 0) setQuantity(saved);
    } catch {
      /* Storage may be disabled. */
    }
  }, [key]);
  function changeQuantity(next: number) {
    setQuantity(next);
    try {
      sessionStorage.setItem(key, String(next));
    } catch {
      /* Keep the in-memory selection. */
    }
  }
  function clearDraft() {
    setQuantity(1);
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* The purchase succeeded even if storage is unavailable. */
    }
  }
  const semanticSearch = useSemanticSearch();
  const zoom = useRef<HTMLDialogElement>(null);
  const category = product.category;
  const available = product.status === "Available";
  return (
    <div className="pb-[calc(6rem+env(safe-area-inset-bottom))] md:pb-0">
      <Link
        className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm hover:underline"
        to={
          category
            ? "/marketplace?category=" + encodeURIComponent(category)
            : "/marketplace"
        }
      >
        <ArrowLeft size={17} />
        {category || "All products"}
      </Link>
      <div className="grid items-start gap-5 md:grid-cols-2 md:gap-10 lg:gap-16">
        <button
          data-purchase-page=""
          aria-label="Zoom product image"
          disabled={!product.imageUrl}
          type="button"
          className="relative mx-auto flex aspect-square w-full max-w-[min(100%,42dvh)] rounded-2xl bg-(--media) md:max-w-none [&>img]:p-3"
          onClick={() => zoom.current?.showModal()}
        >
          <ProductImage product={product} />
          {product.imageUrl && (
            <span className="absolute top-3 right-3 grid size-11 place-items-center rounded-full bg-white text-neutral-900">
              <Maximize2 size={19} />
            </span>
          )}
        </button>
        <dialog
          ref={zoom}
          aria-label="Product photo"
          className="buyer fixed inset-0 m-auto w-[min(96vw,94dvh)] rounded-2xl p-3 backdrop:bg-black/70"
        >
          <div className="mb-2 flex items-center justify-between gap-3">
            <strong className="truncate">{product.name}</strong>
            <button
              aria-label="Close photo"
              className="grid size-11 shrink-0 place-items-center"
              type="button"
              onClick={() => zoom.current?.close()}
            >
              <X />
            </button>
          </div>
          <div className="flex aspect-square rounded-xl bg-(--media)">
            <ProductImage product={product} />
          </div>
        </dialog>
        <div className="flex min-w-0 flex-col gap-4 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap justify-between gap-2 text-xs">
            <span className="font-bold text-(--primary) uppercase tracking-wider">
              {category}
            </span>
            <span className="text-(--muted-foreground)">SKU {product.sku}</span>
          </div>
          <h1 className="font-extrabold text-3xl tracking-tight lg:text-4xl">
            {product.name}
          </h1>
          <p className="font-bold text-2xl">
            ${product.estimatedPrice.toFixed(2)}
          </p>
          <div className="fixed inset-x-0 bottom-0 z-20 flex items-center gap-3 border-(--border) border-t bg-(--background) p-3 pb-[calc(12px+env(safe-area-inset-bottom))] md:static md:border-0 md:p-0">
            {available && (
              <div className="flex items-center rounded-xl border border-(--input-border)">
                <button
                  aria-label="Decrease quantity"
                  type="button"
                  className="grid size-11 place-items-center disabled:text-(--muted-foreground)"
                  disabled={quantity <= 1}
                  onClick={() => changeQuantity(quantity - 1)}
                >
                  <Minus size={16} />
                </button>
                <output
                  aria-label="Quantity"
                  className="min-w-8 text-center font-bold"
                >
                  {quantity}
                </output>
                <button
                  aria-label="Increase quantity"
                  type="button"
                  className="grid size-11 place-items-center"
                  onClick={() => changeQuantity(quantity + 1)}
                >
                  <Plus size={16} />
                </button>
              </div>
            )}
            <Purchase
              onAdded={clearDraft}
              quantity={quantity}
              product={product}
            />
          </div>
          {semanticSearch && product.imageUrl && (
            <Link
              to={`/marketplace?similar=${product.id}`}
              className="inline-flex min-h-11 items-center gap-2 self-start font-semibold text-(--primary) underline"
            >
              <Images size={18} aria-hidden />
              Find similar products
            </Link>
          )}
          <p className="leading-relaxed">{product.description}</p>
          {product.formats?.length ? (
            <p className="text-sm">Formats · {product.formats.join(", ")}</p>
          ) : null}
          {(product.credit || product.license || product.sourceUrl) && (
            <div className="border-(--border) border-t pt-4 text-(--muted-foreground) text-sm">
              <p>{product.credit}</p>
              <p>{product.license}</p>
              {product.sourceUrl && /^https?:\/\//i.test(product.sourceUrl) && (
                <a
                  href={product.sourceUrl}
                  className="inline-flex min-h-11 items-center text-(--primary) underline"
                >
                  View source
                </a>
              )}
            </div>
          )}
        </div>
      </div>
      {relatedProducts.length > 0 && (
        <section className="mt-12 border-(--border) border-t pt-6">
          <h2 className="mb-5 font-bold text-2xl">More products</h2>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {relatedProducts.map((item) => (
              <BuyerProduct key={item.id} product={item} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
