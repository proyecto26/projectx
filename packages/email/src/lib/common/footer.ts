import { storeSettings } from "../../config/store";
import { COLORS, escapeHtml, FONT_SIZES } from "./constants";

export function getFooterTemplate(
  year: number | null = new Date().getFullYear(),
) {
  const { name, origin, supportEmail, social } = storeSettings;
  const link = (label: string, href: string) =>
    `<a href="${escapeHtml(href)}" style="color: ${COLORS.text};">${label}</a>`;
  const links = [
    supportEmail && link("Contact support", `mailto:${supportEmail}`),
    origin && link("Privacy Policy", `${origin}/privacy`),
    origin && link("Terms of Service", `${origin}/terms`),
    ...Object.entries(social).map(([label, url]) => url && link(label, url)),
  ].filter(Boolean);

  if (year === null && !links.length) return "";
  return `
  <mj-section background-color="${COLORS.background}">
    <mj-column>
      ${links.length ? `<mj-text align="center" font-size="${FONT_SIZES.sm}">${links.join(" · ")}</mj-text>` : ""}
      ${
        year !== null
          ? `<mj-text font-size="${FONT_SIZES.xs}" color="${COLORS.textLight}" align="center">
        © ${year} ${escapeHtml(name)}. All rights reserved.
      </mj-text>`
          : ""
      }
    </mj-column>
  </mj-section>
`;
}
