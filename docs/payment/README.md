# Payment Integration Guide

This guide explains how the payment system is integrated into ProjectX using Stripe.

## Architecture Overview

```mermaid
graph TB
    subgraph Frontend
        CheckoutButton[Checkout Button]
        PaymentForm[Payment Form]
    end

    subgraph Backend
        OrderService[Order Service]
        PaymentLib[Payment Library]
        WebhookHandler[Webhook Handler]
    end

    subgraph External
        StripeAPI[Stripe API]
    end

    CheckoutButton --> OrderService
    OrderService --> PaymentLib
    PaymentLib --> StripeAPI
    StripeAPI --> WebhookHandler
    WebhookHandler --> OrderService
```

## Components

### Payment Library (@projectx/payment)

The payment library provides a clean abstraction over Stripe's functionality:

```typescript
// Main components
- PaymentModule          // NestJS module for payment integration
- StripeService         // Service for Stripe operations
- PaymentConfig         // Configuration interface
```

### Integration Points

1. **Order Service**
   - Handles payment intents creation
   - Processes webhook events
   - Updates order status based on payment events

2. **Frontend Components**
   - Checkout button component
   - Payment form integration
   - Real-time payment status updates

## Payment Flow

```mermaid
sequenceDiagram
    participant U as User
    participant F as Frontend
    participant O as Order Service
    participant S as Stripe
    
    U->>F: Click Checkout
    F->>O: Create Payment Intent
    O->>S: Initialize Payment
    S-->>O: Return Client Secret
    O-->>F: Return Payment Details
    F->>S: Submit Payment
    S->>O: Webhook: Payment Result
    O->>F: Update Order Status
```

## Shipping at checkout

A new checkout asks for a shipping address before it starts an order. The authenticated `POST /order` accepts a purchase reference, cart items and a complete address.

```json
{
  "referenceId": "2f67fb98-2429-41dc-9c9f-f6456eaac10d",
  "items": [{ "productId": 117, "quantity": 1 }],
  "shippingAddress": {
    "name": "Alex Rivera",
    "address": "17 Market Street",
    "city": "Oakland",
    "region": "CA",
    "postalCode": "94607",
    "country": "United States"
  }
}
```

Each address field needs one nonblank line of up to 120 characters. Use a new reference for each purchase and an available product ID from your catalog. Order calculates the total from catalog prices and `ORDER_SHIPPING_USD` (default `10`, or `0` for free shipping). The buyer can check the shipping fee and address before paying. Returning to an existing checkout reuses its saved details.

## Webhook Events

Order forwards payment intent events to the Temporal workflow for the corresponding checkout.

| Stripe event | Workflow behavior |
| --- | --- |
| `payment_intent.created`, `payment_intent.processing` | Track the pending payment |
| `payment_intent.succeeded` | Confirm the order and record the completed payment |
| `payment_intent.payment_failed` | Evaluate the decline and offer another attempt when allowed |
| `payment_intent.canceled` | Finish the unpaid order according to the cancellation reason |

See the [payment workflow rules](../backend/TEMPORAL.md#payments-in-the-order-workflows) for the retry limit and timeout.

## Full refunds before shipment

Subscribe the signed `/order/webhook` endpoint to `refund.created`, `refund.updated`, `refund.failed` and `charge.refunded` in addition to the payment events above. Give the integration permission to create and read refunds. The [refund](https://docs.stripe.com/api/refunds/object) identifies its PaymentIntent directly. A dashboard refund need not carry the order’s [metadata](https://docs.stripe.com/metadata#copy-metadata-to-another-object).

In **Admin → Orders**, open a confirmed order and choose **Refund order**. Confirm the full USD amount, including shipping and tax. A pending or uncertain response blocks shipment. Use **Check refund status** to recover the existing attempt. The server reuses its [idempotency key](https://docs.stripe.com/api/idempotent_requests) and checks for an existing refund after a lost response. Only a successful full refund marks the order cancelled and its payment refunded. A rejected refund keeps the original payment. Shipped orders need separate handling.

A payment returned in several parts from the Stripe dashboard also counts once the parts add up to the full amount. Shipment stays on hold while any part is pending, even if the parts do not add up to the payment yet. When Stripe returned only some of the money, **Refund order** sends nothing and asks the administrator to return the rest in Stripe. The store has no partial refunds of its own.

If the bank [returns a previously successful refund](https://docs.stripe.com/refunds#failed-refunds), the webhook verifies the current Stripe status of the refunds that completed the payment. The order stays cancelled and the payment changes to `RefundFailed`. Verify the returned funds in Stripe before arranging repayment with the customer. The store does not send a second refund automatically.

If you send a new full refund from Stripe, the payment changes back to `Refunded` when it succeeds. After repaying the customer another way, open the order, choose **Record repayment** and confirm. The payment changes to `Repaid`, and the order keeps the administrator and the date. This sends no money and can't be undone.

## Testing Payments

### Test Cards

Use these test card numbers for development:

- Success: 4242 4242 4242 4242
- Requires Authentication: 4000 0025 0000 3155
- Payment Fails: 4000 0000 0000 9995

### Testing Webhooks

Use Stripe test mode. Set `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY` to the corresponding test keys in your local environment. Start the Stripe CLI listener and leave it running.

```sh
stripe login
stripe listen --forward-to localhost:8082/order/webhook
```

Set `STRIPE_WEBHOOK_SECRET` to the listener's signing secret in the local environment and restart Order. Create a checkout through the storefront so the payment intent carries the order reference and user ID. Check the [test scenarios](qa/README.md). Generic CLI triggers lack the metadata needed to update a ProjectX order.

If you need a public endpoint, set `NGROK_AUTHTOKEN` locally and run `docker compose --profile ngrok up -d ngrok-order`. Find the public URL in the [local inspector](http://localhost:4040/), append `/order/webhook` and use the signing secret for that test endpoint.

## Security Considerations

1. **Environment Variables**
   - `STRIPE_SECRET_KEY`: Never expose in client-side code
   - `STRIPE_WEBHOOK_SECRET`: Used to verify webhook signatures

2. **Webhook Verification**
   - All webhooks are verified using Stripe signatures
   - Invalid signatures are rejected

3. **Error Handling**
   - Payment errors are logged and monitored
   - Users receive appropriate error messages

## Order email

Set `ORDER_EMAIL_ORIGIN` on the Order service to the public HTTPS origin of your storefront, without a path. If you set [`STORE_ORIGIN`](../architecture/README.md#storefront), both origins must match. Setting the storefront origin alone keeps order email disabled. For local development, `http://localhost:3000` also works. Configure the [transactional sender](../architecture/README.md#transactional-email-rollout) and restart Order. Leave the origin empty to disable order email independently of login codes.

Open the local [confirmation](http://localhost:3000/email/order_success), [failed payment](http://localhost:3000/email/order_failed) and [cancellation](http://localhost:3000/email/order_cancelled) previews to check the layout with sample data. Previews never send mail. See the [browser captures and delivery checks](../qa/order-email/README.md).

After settlement, a separate Temporal workflow reads the buyer, purchased quantities, recorded prices and totals from the order. The receipt links to the signed-in buyer’s order summary. A retryable decline leaves the order pending and sends nothing. The final failed or cancelled notice explains that the customer was not charged. Refunds do not trigger a cancellation notice.

Delivery uses one workflow ID and one provider key per order reference. The activity retries transient errors up to six times within ten minutes. A permanent rejection or exhausted retries leave the payment and order unchanged. Check the `deliverOrderEmail` workflow in Temporal to diagnose delivery.

## Monitoring and Debugging

1. **Logging**
   - Payment attempts are logged
   - Webhook events are logged
   - Error details are captured

2. **Stripe Dashboard**
   - Monitor payments in real-time
   - View webhook delivery attempts
   - Debug payment issues

## Common Issues

1. **Webhook Failures**
   - Check webhook secret is correct
   - Verify ngrok/Stripe CLI is running
   - Check Order service logs

2. **Payment Failures**
   - Verify test card numbers
   - Check Stripe dashboard for error details
   - Verify client secret handling

## Resources

- [Stripe API Documentation](https://stripe.com/docs/api)
- [Stripe Testing Guide](https://stripe.com/docs/testing)
- [Webhook Integration Guide](https://stripe.com/docs/webhooks)
- [Stripe CLI Documentation](https://stripe.com/docs/stripe-cli) 