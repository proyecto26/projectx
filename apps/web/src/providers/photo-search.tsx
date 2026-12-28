import {
  PageSearchContext,
  PHOTO_TYPES,
  PhotoSearchContext,
} from "@projectx/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useLocation, useNavigate, useRevalidator } from "react-router";
import { PRODUCT_SEARCH_QUERY_KEY } from "@/hooks/useProductSearch";
import { useSemanticSearch } from "@/hooks/useSemanticSearch";
import { useAuth } from "./auth";

type Photo = {
  /** Links the photo to its results page, `/marketplace?photo=<id>` */
  id: string;
  input: File | string;
  /** Status the server would refuse the file with, known before the upload */
  refused?: 413 | 415;
  /** For the preview. A refused file has none: it may be too much to decode. */
  url?: string;
};

const PhotoContext = createContext<{ photo: Photo | null; clear: () => void }>({
  photo: null,
  clear: () => {},
});

/** The last photo picked. It only lives in this tab, until a reload. */
export const usePhoto = () => use(PhotoContext);

export function PhotoSearchProvider({ children }: { children: ReactNode }) {
  const semanticSearch = useSemanticSearch();
  const enabled = !!semanticSearch;
  const { isAuthenticated } = useAuth();
  const links = isAuthenticated && semanticSearch?.pageSearch;
  const [photo, setPhoto] = useState<Photo | null>(null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { revalidate } = useRevalidator();
  const { pathname, search } = useLocation();

  useEffect(
    () => () => {
      if (!photo) return;
      if (photo.url) URL.revokeObjectURL(photo.url);
      // Its lists hold the file, to send it again
      queryClient.removeQueries({
        queryKey: [PRODUCT_SEARCH_QUERY_KEY, photo.id],
      });
    },
    [photo, queryClient],
  );

  // Another tab can have signed out meanwhile
  useEffect(() => {
    if (!photo) return;
    const check = () => {
      if (document.visibilityState === "visible") void revalidate();
    };
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [photo, revalidate]);

  // Semantic search can be turned off while the tab is open
  useEffect(() => {
    if (!enabled || (!links && typeof photo?.input === "string"))
      setPhoto(null);
  }, [enabled, links, photo]);

  function pick(file: File | string, words?: string) {
    const id =
      typeof file === "string" ? `link-${Date.now()}` : String(Date.now());
    if (typeof file === "string") {
      setPhoto({ id, input: file });
    } else {
      const refused = !PHOTO_TYPES.includes(file.type)
        ? 415
        : file.size > (semanticSearch?.imageMaxBytes ?? 0)
          ? 413
          : undefined;
      setPhoto({
        id,
        input: file,
        refused,
        url: refused ? undefined : URL.createObjectURL(file),
      });
    }
    const params = new URLSearchParams({ photo: id });
    if (words?.trim()) params.set("search", words.trim());
    const category =
      pathname === "/marketplace" &&
      new URLSearchParams(search).get("category");
    if (category) params.set("category", category);
    navigate(`/marketplace?${params}`, { state: { focusResults: true } });
  }

  const value = useMemo(
    () => ({ photo, clear: () => setPhoto(null) }),
    [photo],
  );
  return (
    <PhotoSearchContext
      value={enabled ? (isAuthenticated ? pick : "/login") : null}
    >
      <PageSearchContext value={links ? pick : null}>
        <PhotoContext value={value}>{children}</PhotoContext>
      </PageSearchContext>
    </PhotoSearchContext>
  );
}
