# Project Architecture Overview

This document provides a high-level overview of the ProjectX architecture, a full-stack event-driven application using Temporal workflows and React.

## System Architecture

```mermaid
graph TB
    subgraph Frontend
        Web[Web App - React/React Query]
    end

    subgraph Backend
        Auth[Auth Service]
        Order[Order Service]
        Product[Product Service]
        Temporal[Temporal Server]
        DB[(PostgreSQL)]
        Email[Email package]
        Payment[Payment package]
    end

    Web --> Auth
    Web --> Order
    Web --> Product
    Auth --> DB
    Order --> DB
    Product --> DB
    Order --> Temporal
    Order --> Payment
    Auth --> Temporal
    Auth --> Email
    Payment --> Stripe[Stripe API]
    Email --> Resend[Resend API]
```

## Authentication Flow

```mermaid
sequenceDiagram
    participant C as Client
    participant A as Auth Service
    participant E as Email Service
    participant O as Order Service

    C->>A: POST /auth/login (email)
    A->>E: Send verification code
    E-->>C: Email with code
    C->>A: POST /auth/verify-code
    A-->>C: JWT Token
    C->>O: Request with JWT
    Note over O: Validate JWT
    O-->>C: Protected Resource
```

## Event Flow - Payment Processing

```mermaid
sequenceDiagram
    participant C as Client
    participant O as Order Service
    participant T as Temporal
    participant S as Stripe

    C->>O: POST /order
    O->>T: Start Payment Workflow
    T->>S: Create Payment Intent
    S-->>T: Payment Intent Created
    T-->>O: Return Client Secret
    O-->>C: Return Checkout Details
    C->>S: Complete Payment
    S->>O: POST /order/webhook
    O->>T: Signal Payment Status
    T->>O: Record payment and order status
```

## Service Architecture

### Auth Service (Port 8081)

Auth manages user accounts and signs JWTs after a successful code check.

| Public request | Result |
| --- | --- |
| `POST /auth/login` | Start email verification |
| `POST /auth/verify-code` | Verify the login code |
| `GET /health` | Service health |

### Order Service (Port 8082)

Order coordinates checkout and payments through Temporal. It accepts signed Stripe events at `POST /order/webhook` and serves a public health check at `GET /health`. Buyer requests require a JWT.

| Buyer request | Result |
| --- | --- |
| `POST /order` | Start checkout |
| `GET /order/history` | Order history |
| `GET /order/summary/:orderId` | Order summary |
| `GET /order/status/:referenceId` | Order status |
| `GET /order/stream/:referenceId` | Order updates |
| `DELETE /order/:referenceId` | Request cancellation |

### Product Service (Port 8083)

The product service exposes a read-only catalog. Its public endpoints support the following requests.

| Request | Result |
| --- | --- |
| `GET /product` | Product listings with search, category filters and pagination |
| `GET /product/categories` | Catalog categories |
| `GET /product/:id` | Product details |
| `GET /health` | Service health |

Customers can buy a product only when its status is `Available`. The order service checks each product before starting the order workflow and again when it creates the order.

The template does not track stock counts. If your store needs them, add stock tracking to your catalog and checkout.

### Shared Libraries
- `@projectx/core`: Core utilities and configurations
  - Authentication middleware
  - Health checks
  - Common security setup
- `@projectx/db`: Database access and models
- `@projectx/email`: Email service integration
- `@projectx/payment`: Payment provider integration
- `@proyecto26/temporal-workflows` provides the NestJS client and worker integration.

## Data Flow

```mermaid
flowchart LR
    subgraph User Flow
        Login --> CreateOrder
        CreateOrder --> ProcessPayment
        ProcessPayment --> UpdateOrder
    end

    subgraph System Flow
        A[Auth Service] --> D[(Database)]
        O[Order Service] --> D
        P[Product Service] --> D
        O --> T[Temporal]
        T --> Stripe[Stripe payment activities]
        A --> T
        T --> E[Login email activities]
    end
```

## Security Architecture

```mermaid
flowchart TB
    subgraph Authentication
        Login[Login Request]
        Verify[Verify Code]
        JWT[JWT Token]
    end

    subgraph Authorization
        Guard[JWT Guard]
        Public[Public Endpoints]
        Protected[Protected Endpoints]
    end

    Login --> Verify
    Verify --> JWT
    JWT --> Guard
    Guard --> Protected
    Public --> Response[Response]
    Protected --> Response
```

## Technology Stack
- **Frontend**: React, React Query, TailwindCSS
- **Backend**: NestJS, TypeScript
- **Database**: PostgreSQL
- **Workflow Engine**: Temporal
- **Payment Processing**: Stripe
- **Email Service**: Resend
- **Development Tools**: Docker, Turbo Monorepo

## Environment Configuration
Each service requires specific environment variables:

### Auth Service
- `AUTH_PORT`: Service port (default: 8081)
- `LOGIN_CODE_SECRET` is a separate secret shared by all auth workers. Generate it once with `openssl rand -hex 32`.
- `JWT_SECRET`: Secret for JWT signing
- `RESEND_API_KEY`: For email notifications

### Order Service
- `ORDER_PORT`: Service port (default: 8082)
- `ORDER_SHIPPING_USD`: Flat shipping per order in USD, with up to two decimal places. Defaults to `10`. Use `0` for free shipping. Restart Order after changing it. Existing orders keep their recorded cost.
- `JWT_SECRET`: Same secret as Auth service
- `STRIPE_SECRET_KEY`: Stripe API key
- `STRIPE_WEBHOOK_SECRET`: Stripe webhook signing secret
- `RESEND_API_KEY`: For email notifications

### Product Service
- `PRODUCT_PORT`: Service port (default: 8083)
- `JWT_SECRET`: Same secret as Auth service

### Storefront

Set the public `STORE_*` values in the [root environment file](../../.env.example) and pass the same values to Web, Auth and Order at runtime. Restart all three after editing them. The root loader exposes only the storefront fields to the browser.

- `STORE_NAME` defaults to ProjectX. It also names the installed app. Quote it in your environment file if it includes spaces. Set the sender display name separately with `EMAIL_FROM_NAME`.
- `STORE_ORIGIN` is the public HTTPS origin, without a path. Local development also accepts `http://localhost:3000`. Email links to the storefront and legal pages need this value. Delivery of [order emails](../payment/README.md#order-email) stays opt-in.
- `STORE_LOGO_PATH` is an optional public file such as `/brand.png`. Put the file under `apps/web/public` before building Web. Emails include the image when the origin is set. An empty path keeps the current header icon and uses the store name in email.
- `STORE_SUPPORT_EMAIL` and the HTTPS profiles `STORE_FACEBOOK_URL`, `STORE_INSTAGRAM_URL`, `STORE_GITHUB_URL` are optional. Empty values hide the links. Set your support address and review the sample legal pages before going live.

Open [the login preview](http://localhost:3000/email/auth_login) and [the receipt preview](http://localhost:3000/email/order_success) to check the shared branding without sending mail.

## Transactional email rollout

1. [Verify the sender domain in Resend](https://resend.com/domains) and create a sending key. Set `RESEND_API_KEY`, `EMAIL_FROM` and `EMAIL_FROM_NAME` for auth, order and any generated service with email enabled. Use a simple display name such as `Demo Shop` without commas or address delimiters. Supply the key through deployment secrets. Set `LOGIN_CODE_SECRET` in auth only.
2. Drain in-flight login email activities before switching providers. Keep the previous image and credentials available during verification. Deploy the updated services together and keep sender settings, templates and the login secret stable across retries.
3. Sign in with a controlled test inbox. Confirm the displayed sender, subject and six-digit code. Verify that code in the same session. Confirm a fresh login starts another delivery. Retire previous credentials only after this check succeeds.
4. If delivery or verification fails, pause new login requests, drain sends, restore the prior images and environment, then repeat the inbox check. Ask affected users to start a fresh login.

The auth activity derives the code from the login secret, recipient and Temporal run and activity IDs. Its [Resend idempotency key](https://resend.com/docs/dashboard/emails/idempotency-keys) uses the same run and activity IDs across attempts. The footer year comes from the initial schedule time to keep the request stable through a year boundary. Rotate the login secret only after pending sends finish.

## Health Monitoring
Auth, Order and Product expose `GET /health` outside their API prefixes. The shared checks cover PostgreSQL connectivity and process memory. Check [Compose service status](INFRASTRUCTURE.md#commands) separately.
