import { PhotoSearchContext } from "@projectx/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router";
import { PRODUCT_SEARCH_QUERY_KEY } from "@/hooks/useProductSearch";
import { useSemanticSearch } from "@/hooks/useSemanticSearch";

type Photo = {
  /** Links the photo to its results page, `/marketplace?photo=<id>` */
  id: string;
  file: File;
  /** For the preview */
  url: string;
};

const PhotoContext = createContext<{ photo: Photo | null; clear: () => void }>({
  photo: null,
  clear: () => {},
});

/** The last photo picked. It only lives in this tab, until a reload. */
export const usePhoto = () => use(PhotoContext);

export function PhotoSearchProvider({ children }: { children: ReactNode }) {
  const enabled = !!useSemanticSearch();
  const [photo, setPhoto] = useState<Photo | null>(null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();

  useEffect(
    () => () => {
      if (!photo) return;
      URL.revokeObjectURL(photo.url);
      // Its lists hold the file, to send it again
      queryClient.removeQueries({
        queryKey: [PRODUCT_SEARCH_QUERY_KEY, photo.id],
      });
    },
    [photo, queryClient],
  );

  // Semantic search can be turned off while the tab is open
  useEffect(() => {
    if (!enabled) setPhoto(null);
  }, [enabled]);

  function pick(file: File) {
    const id = String(Date.now());
    setPhoto({ id, file, url: URL.createObjectURL(file) });
    const params = new URLSearchParams({ photo: id });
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
    <PhotoSearchContext value={enabled ? pick : null}>
      <PhotoContext value={value}>{children}</PhotoContext>
    </PhotoSearchContext>
  );
}
