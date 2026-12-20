import mjml from "mjml";

import { COLORS } from "./constants";
import { getFooterTemplate } from "./footer";
import { getHeadTemplate } from "./head";
import { getHeaderTemplate } from "./header";

export const getBodyTemplate = (
  body: string,
  title?: string,
  preview?: string,
  year?: number,
) => `
<mjml>
  ${getHeadTemplate(title, preview)}

  <mj-body background-color="${COLORS.background}">
    ${getHeaderTemplate()}
    ${body}
    ${getFooterTemplate(year)}
  </mj-body>
</mjml>
`;

export const getEmailHtml = (body: string, year?: number) => {
  const { errors, html } = mjml(
    getBodyTemplate(body, undefined, undefined, year),
  );
  if (errors?.length) {
    throw new Error(errors[0]?.formattedMessage || "Unknown error");
  }
  return html;
};
