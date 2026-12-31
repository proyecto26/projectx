import mjml from "mjml";
import { PROJECT_NAME } from "../common/constants";

export type OrderEmailData = {
  orderId: number;
  orderUrl: string;
};

export type OrderReceipt = OrderEmailData & {
  items: { name: string; quantity: number; price: number }[];
  shipping: number;
  tax: number;
  total: number;
};

const usd = new Intl.NumberFormat("en-US", {
  currency: "USD",
  style: "currency",
});

const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

function totals(receipt: OrderReceipt) {
  const row = (label: string, amount: number, total = false) =>
    `<tr style="font-weight:${total ? 700 : 400}">
      <td style="padding: 10px 0; border-top: 1px solid #dde5e2; overflow-wrap: anywhere">${label}</td>
      <td align="right" style="padding: 10px 0 10px 12px; border-top: 1px solid #dde5e2; white-space: nowrap">${usd.format(amount)}</td>
    </tr>`;
  return `<mj-table font-size="15px" color="#1a1a1d" cellpadding="0" cellspacing="0">
    ${receipt.items.map((item) => row(`${item.quantity} × ${escapeHtml(item.name)}`, item.quantity * item.price)).join("")}
    ${row("Shipping", receipt.shipping)}
    ${row("Tax", receipt.tax)}
    ${row("Total paid (USD)", receipt.total, true)}
  </mj-table>`;
}

export function renderOrderEmail(
  data: OrderEmailData,
  title: string,
  message: string,
  receipt?: OrderReceipt,
) {
  const url = escapeHtml(data.orderUrl);
  const { html, errors } = mjml(`<mjml>
    <mj-head>
      <mj-title>${title} · #${data.orderId}</mj-title>
      <mj-preview>${message}</mj-preview>
      <mj-attributes>
        <mj-all font-family="Arial, sans-serif" />
        <mj-text color="#1a1a1d" font-size="16px" line-height="1.5" />
      </mj-attributes>
    </mj-head>
    <mj-body width="560px" background-color="#f3f5f4">
      <mj-section padding="24px 0 12px">
        <mj-column>
          <mj-text font-size="20px" font-weight="700" color="#0f766e">${PROJECT_NAME}</mj-text>
        </mj-column>
      </mj-section>
      <mj-section padding="18px 0" background-color="#ffffff" border-radius="14px">
        <mj-column>
          <mj-text font-size="14px" color="#535c5b" padding-bottom="0">Order #${data.orderId}</mj-text>
          <mj-text font-size="26px" line-height="1.25" font-weight="700">${title}</mj-text>
          <mj-text>${message}</mj-text>
          ${receipt ? totals(receipt) : ""}
          <mj-button href="${url}" background-color="#0f766e" color="#ffffff" align="left" font-size="16px" font-weight="700" border-radius="10px" inner-padding="14px 22px">
            View order
          </mj-button>
        </mj-column>
      </mj-section>
      <mj-section padding="8px 0 24px">
        <mj-column>
          <mj-text font-size="14px" color="#535c5b">Sign in with the email address you used at checkout.</mj-text>
        </mj-column>
      </mj-section>
    </mj-body>
  </mjml>`);
  if (errors.length) throw new Error("Could not render order email");
  return html;
}
