import { getLoginEmailHtml, type LoginEmailData } from "./auth/login";
import {
  getOrderCancelledEmailHtml,
  getOrderFailedEmailHtml,
} from "./order/orderFailed";
import {
  getOrderPendingEmailHtml,
  type OrderPendingEmailData,
} from "./order/orderPending";
import {
  getOrderRefundedEmailHtml,
  type OrderRefundEmailData,
} from "./order/orderRefunded";
import { getOrderSuccessEmailHtml } from "./order/orderSuccess";
import type { OrderEmailData, OrderReceipt } from "./order/receipt";
import { EmailTemplates } from "./template";

export type EmailTemplateDataMap = {
  [EmailTemplates.AuthLogin]: LoginEmailData;
  [EmailTemplates.OrderPending]: OrderPendingEmailData;
  [EmailTemplates.OrderSuccess]: OrderReceipt;
  [EmailTemplates.OrderFailed]: OrderEmailData;
  [EmailTemplates.OrderCancelled]: OrderEmailData;
  [EmailTemplates.OrderRefunded]: OrderRefundEmailData;
};

export function createEmailTemplate<T extends EmailTemplates>(
  templateKey: T,
  data: EmailTemplateDataMap[T],
) {
  switch (templateKey) {
    case EmailTemplates.AuthLogin:
      return getLoginEmailHtml(data as LoginEmailData);
    case EmailTemplates.OrderPending:
      return getOrderPendingEmailHtml(data as OrderPendingEmailData);
    case EmailTemplates.OrderSuccess:
      return getOrderSuccessEmailHtml(data as OrderReceipt);
    case EmailTemplates.OrderFailed:
      return getOrderFailedEmailHtml(data as OrderEmailData);
    case EmailTemplates.OrderCancelled:
      return getOrderCancelledEmailHtml(data as OrderEmailData);
    case EmailTemplates.OrderRefunded:
      return getOrderRefundedEmailHtml(data as OrderRefundEmailData);
    default:
      return null;
  }
}
