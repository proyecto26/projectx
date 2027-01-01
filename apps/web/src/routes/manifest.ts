import { storeSettings } from "@projectx/email";
import { webManifest } from "@/config/manifest";

export function loader() {
  return Response.json(webManifest(storeSettings.name), {
    headers: { "Content-Type": "application/manifest+json" },
  });
}
