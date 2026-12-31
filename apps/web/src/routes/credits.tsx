import { storeMeta } from "@/config/store";
import { CreditsPage } from "@/pages/CreditsPage";

export const meta = storeMeta(
  "Credits",
  "Sources and licenses of the 3D models in the demo catalog.",
);

export default function Credits() {
  return <CreditsPage />;
}
