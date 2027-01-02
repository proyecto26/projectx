import {
  EmailTemplates,
  getEmailTemplate,
  storeSettings,
} from "@projectx/email";
import { data } from "react-router";
import type { Route } from "./+types/email";

export const loader = ({ params, request }: Route.LoaderArgs) => {
  const html = preview(params.template, request.url);
  if (!html) {
    return data(null, { status: 404 });
  }
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
};

function preview(template: string, url: string) {
  const order = {
    orderId: 123,
    orderUrl: new URL("/order/123/summary", storeSettings.origin ?? url).href,
  };
  switch (template) {
    case EmailTemplates.AuthLogin:
      return getEmailTemplate(template, {
        token: "123",
        expiresInMinutes: 10,
        userName: "John Doe",
      });
    case EmailTemplates.OrderPending:
      return getEmailTemplate(template, { orderId: "123" });
    case EmailTemplates.OrderCancelled:
    case EmailTemplates.OrderFailed:
      return getEmailTemplate(template, order);
    case EmailTemplates.OrderRefunded:
      return getEmailTemplate(template, { ...order, amount: 86.5 });
    case EmailTemplates.OrderSuccess:
      return getEmailTemplate(template, {
        ...order,
        items: [
          { name: "Glass marble", quantity: 2, price: 22 },
          { name: "Hard hat", quantity: 1, price: 28 },
        ],
        shipping: 10,
        tax: 4.5,
        total: 86.5,
      });
    default:
      return null;
  }
}
