import { useQuery } from "@tanstack/react-query";
import axios from "axios";

/** Shows the admin link. Every admin request is still checked on the server. */
export function useAdminAccess(email?: string) {
  const { data } = useQuery({
    queryKey: ["admin-access", email],
    queryFn: async ({ signal }) =>
      (await axios.get<{ isAdmin: boolean }>("/admin-access", { signal })).data,
    enabled: !!email,
    staleTime: 0,
    retry: false,
  });
  return !!email && data?.isAdmin === true;
}
