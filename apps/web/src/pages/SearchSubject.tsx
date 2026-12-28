import { isPageLink, PageSearchContext, PhotoSearchButton } from "@projectx/ui";
import { type ReactNode, use, useState } from "react";
import { Form, Link, useNavigate, useSearchParams } from "react-router";
import { usePhoto } from "@/providers";

const ACTION =
  "inline-flex min-h-11 items-center font-bold text-(--primary) underline";

/** The picture the results are compared with, above them */
function Subject({
  image,
  alt = "",
  children,
}: {
  image?: string;
  alt?: string;
  children: ReactNode;
}) {
  const [failed, setFailed] = useState<string>();
  return (
    <div className="mb-4 flex items-center gap-4 rounded-xl bg-(--muted) p-3 text-sm md:mb-6">
      {image && failed !== image && (
        <img
          src={image}
          alt={alt}
          onError={() => setFailed(image)}
          className="size-20 shrink-0 rounded-lg bg-(--media) object-cover md:size-24"
        />
      )}
      <div className="min-w-0 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

export function PhotoSubject({
  missing,
  search,
  byLink,
}: {
  missing: boolean;
  search?: string;
  byLink: boolean;
}) {
  const { photo, clear } = usePhoto();
  const searchPage = use(PageSearchContext);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const category = params.get("category");
  return (
    <Subject image={missing ? undefined : photo?.url} alt="Your photo">
      <p>
        {byLink
          ? missing
            ? "This link is no longer in this tab. Paste it into search again."
            : "We use the product page’s main image for this search."
          : missing
            ? "Your photo isn’t kept when you reload the page or remove it. Choose it again to search."
            : "Your photo is used only for this search and isn’t stored."}
      </p>
      <div className="flex flex-wrap gap-x-5">
        <PhotoSearchButton className={ACTION} getSearch={() => search}>
          {byLink
            ? "Use a photo instead"
            : missing
              ? "Choose a photo"
              : "Change photo"}
        </PhotoSearchButton>
        {!missing && (
          <button
            type="button"
            className={ACTION}
            onClick={() => {
              clear();
              const remaining = new URLSearchParams();
              if (category) remaining.set("category", category);
              if (search) remaining.set("search", search);
              navigate(
                { pathname: "/marketplace", search: remaining.toString() },
                { state: { focusResults: true } },
              );
            }}
          >
            {byLink ? "Remove link" : "Remove photo"}
          </button>
        )}
      </div>
      {!missing && photo?.url && (
        <Form
          method="get"
          action="/marketplace"
          onSubmit={(event) => {
            const words = new FormData(event.currentTarget).get("search");
            if (typeof words === "string" && isPageLink(words)) {
              event.preventDefault();
              searchPage?.(words.trim());
            }
          }}
          state={{ focusResults: true }}
          className="flex flex-wrap items-center gap-2"
        >
          <input type="hidden" name="photo" value={photo.id} />
          {category && <input type="hidden" name="category" value={category} />}
          <input
            key={search ?? ""}
            type="search"
            name="search"
            autoComplete="off"
            spellCheck={false}
            defaultValue={search}
            aria-label="Refine your photo search"
            placeholder="Add words to your photo"
            className="h-11 min-w-0 flex-1 basis-44 rounded-lg border border-(--input-border) bg-(--background) px-3 text-base"
          />
          <button type="submit" className={ACTION}>
            Refine results
          </button>
        </Form>
      )}
    </Subject>
  );
}

export function ProductSubject({
  id,
  name,
  imageUrl,
  found,
}: {
  id: number;
  name: string;
  imageUrl?: string;
  found: boolean;
}) {
  return (
    <Subject image={imageUrl}>
      {found && <p>You may also like these products.</p>}
      <Link to={`/product/${id}`} className={ACTION}>
        Back to {name}
      </Link>
    </Subject>
  );
}
