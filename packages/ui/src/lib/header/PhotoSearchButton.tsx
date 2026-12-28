import { Camera } from "lucide-react";
import {
  type Context,
  createContext,
  type ReactNode,
  use,
  useRef,
} from "react";

/** What image search reads. iOS turns its HEIC photos into one of them. */
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

/**
 * Starts a search with the photo, or the URL to log in at first. Without it,
 * the buttons aren't shown.
 */
type PhotoSearch = ((photo: File, search?: string) => void) | string | null;
export const PhotoSearchContext: Context<PhotoSearch> =
  createContext<PhotoSearch>(null);

/** Keep product links out of suggestions, searches by words and photo captions. */
export const PageSearchContext: Context<((url: string) => void) | null> =
  createContext<((url: string) => void) | null>(null);
export const isPageLink = (value: string) =>
  /https?:|:\/\/|^\/\//i.test(value.trim());

export function PhotoSearchButton({
  className = "grid size-11 shrink-0 place-items-center rounded-xl text-(--primary)",
  onPick,
  getSearch,
  children,
}: {
  className?: string;
  /** Runs before the search starts, for example to close a panel */
  onPick?: () => void;
  /** Read unsubmitted words before closing the search panel. */
  getSearch?: () => string | undefined;
  /** An icon by default */
  children?: ReactNode;
}) {
  const search = use(PhotoSearchContext);
  const input = useRef<HTMLInputElement>(null);
  if (!search) return null;
  if (typeof search === "string")
    return (
      // A document, so an identity gateway can redirect it off-site
      <a
        href={search}
        aria-label="Log in to search by photo"
        title="Log in to search by photo"
        className={className}
      >
        {children ? (
          "Log in to search by photo"
        ) : (
          <Camera size={20} aria-hidden />
        )}
      </a>
    );
  return (
    <>
      <button
        type="button"
        aria-label={children ? undefined : "Search by photo"}
        onClick={() => input.current?.click()}
        className={className}
      >
        {children ?? <Camera size={20} aria-hidden />}
      </button>
      <input
        ref={input}
        type="file"
        hidden
        accept={PHOTO_TYPES.join()}
        onChange={(event) => {
          const photo = event.target.files?.[0];
          // The same photo can be picked again
          event.target.value = "";
          if (!photo) return;
          const words = getSearch?.();
          onPick?.();
          search(photo, words);
        }}
      />
    </>
  );
}
