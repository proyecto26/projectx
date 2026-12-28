import type { ProductDto } from "@projectx/models";
import { BuyerAction } from "@projectx/ui";
import { useState } from "react";
import { Link } from "react-router";
import { useCart } from "react-use-cart";
import type { CatalogProduct } from "@/types/catalog";

export function ProductImage({ product }: { product: CatalogProduct }) {
  const [failedThumbnail, setFailedThumbnail] = useState("");
  const [failedSource, setFailedSource] = useState("");
  const thumbnail = product.thumbnailUrl;
  const useThumbnail = thumbnail && failedThumbnail !== thumbnail;
  const src = useThumbnail ? thumbnail : product.imageUrl;
  const failed = () =>
    useThumbnail ? setFailedThumbnail(src) : setFailedSource(src);
  return src && (useThumbnail || src !== failedSource) ? (
    <img
      key={src}
      src={src}
      alt={product.name}
      ref={(image) => {
        // The browser can finish an SSR image request before hydration.
        if (image?.complete && !image.naturalWidth) failed();
      }}
      onError={failed}
      className="size-full object-contain"
    />
  ) : (
    <span className="m-auto text-center text-neutral-800 text-sm">
      Image unavailable
    </span>
  );
}

export function Purchase({
  product,
  quantity = 1,
  compact = false,
  onAdded,
}: {
  product: ProductDto;
  quantity?: number;
  compact?: boolean;
  onAdded?: () => void;
}) {
  const { addItem } = useCart();
  const unavailable = product.status !== "Available";
  if (compact && unavailable)
    return (
      <span className="text-(--muted-foreground) text-sm">Unavailable</span>
    );
  return (
    <BuyerAction
      name={product.name}
      quantity={quantity}
      compact={compact}
      unavailable={unavailable}
      onAdd={() => {
        addItem(
          {
            id: String(product.id),
            name: product.name,
            price: product.estimatedPrice,
            image: product.imageUrl,
            currency: "USD",
          },
          quantity,
        );
        onAdded?.();
      }}
    />
  );
}

export function BuyerProduct({ product }: { product: CatalogProduct }) {
  return (
    <article className="flex min-w-0 flex-col">
      <Link
        to={"/product/" + product.id}
        className="group flex flex-1 flex-col rounded-xl"
      >
        <div className="flex aspect-square w-full overflow-hidden rounded-xl bg-(--media) p-2">
          <ProductImage product={product} />
        </div>
        <span className="mt-3 text-(--muted-foreground) text-xs [overflow-wrap:anywhere]">
          {product.category}
        </span>
        <h2 className="mt-1 font-semibold text-sm [overflow-wrap:anywhere] group-hover:underline md:text-base">
          {product.name}
        </h2>
      </Link>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-1">
        <strong className="text-lg [overflow-wrap:anywhere]">
          ${product.estimatedPrice.toFixed(2)}
        </strong>
        <Purchase compact product={product} />
      </div>
    </article>
  );
}
