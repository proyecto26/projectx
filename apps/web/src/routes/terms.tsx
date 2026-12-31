import { storeMeta } from "@/config/store";
import { TermsPage } from "@/pages/TermsPage";

export const meta = storeMeta(
  "Terms of Use",
  "Read the terms and conditions for using our marketplace.",
);

export default function Terms() {
  return <TermsPage />;
}
