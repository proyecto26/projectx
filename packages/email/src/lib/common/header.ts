import { storeSettings } from "../../config/store";
import { COLORS, escapeHtml, FONT_SIZES, FONT_WEIGHTS } from "./constants";

export function getHeaderTemplate() {
  const { name, origin, logoPath } = storeSettings;
  const label = escapeHtml(name);
  const href = origin && `${origin}/marketplace`;
  return `
  <mj-section padding="24px 0 0" background-color="${COLORS.white}">
    <mj-column>
      ${href && logoPath ? `<mj-image src="${origin}${logoPath}" width="48px" alt="" href="${href}" />` : ""}
      <mj-text align="center" font-size="${FONT_SIZES.xl}" font-weight="${FONT_WEIGHTS.bold}">
        ${href ? `<a href="${href}" style="color: inherit; text-decoration: none;">${label}</a>` : label}
      </mj-text>
    </mj-column>
  </mj-section>
`;
}
