import { storeMeta } from "@/config/store";
import { PrivacyPage } from "@/pages/PrivacyPage";

export const meta = storeMeta(
  "Privacy Policy",
  "Learn how we collect, use, and protect your personal information.",
);

export default function Privacy() {
  return <PrivacyPage />;
}
