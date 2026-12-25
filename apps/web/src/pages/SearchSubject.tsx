import { PhotoSearchButton } from "@projectx/ui";
import { type ReactNode, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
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
  refused,
}: {
  missing: boolean;
  /** It isn't previewed, because it may be too large to decode */
  refused: boolean;
}) {
  const { photo, clear } = usePhoto();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  return (
    <Subject
      image={missing || refused ? undefined : photo?.url}
      alt="Your photo"
    >
      <p>
        {missing
          ? "Your photo isn’t kept when you reload the page or remove it. Choose it again to search."
          : "Your photo is used only for this search and isn’t stored."}
      </p>
      <div className="flex flex-wrap gap-x-5">
        <PhotoSearchButton className={ACTION}>
          {missing ? "Choose a photo" : "Change photo"}
        </PhotoSearchButton>
        {!missing && (
          <button
            type="button"
            className={ACTION}
            onClick={() => {
              clear();
              const category = params.get("category");
              navigate(
                category
                  ? `/marketplace?${new URLSearchParams({ category })}`
                  : "/marketplace",
                { state: { focusResults: true } },
              );
            }}
          >
            Remove photo
          </button>
        )}
      </div>
    </Subject>
  );
}

export function ProductSubject({
  id,
  name,
  imageUrl,
}: {
  id: number;
  name: string;
  imageUrl?: string;
}) {
  return (
    <Subject image={imageUrl}>
      <p>Products whose picture looks most like this one.</p>
      <Link to={`/product/${id}`} className={ACTION}>
        Back to {name}
      </Link>
    </Subject>
  );
}
