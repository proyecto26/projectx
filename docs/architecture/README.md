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
        Email[Email Service]
        Payment[Payment Service]
    end

    Web --> Auth
    Web --> Order
    Web --> Product
    Auth --> DB
    Order --> DB
    Product --> DB
    Order --> Temporal
    Order --> Payment
    Order --> Email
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

    C->>A: POST /login (email)
    A->>E: Send verification code
    E-->>C: Email with code
    C->>A: POST /verify-code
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
    participant E as Email Service

    C->>O: Create Order
    O->>T: Start Payment Workflow
    T->>S: Create Payment Intent
    S-->>T: Payment Intent Created
    T->>C: Return Client Secret
    C->>S: Complete Payment
    S->>O: Webhook: Payment Success
    O->>T: Signal Payment Status
    T->>E: Send Confirmation Email
    E-->>C: Email Sent
```

## Service Architecture

### Auth Service (Port 8081)
- JWT-based authentication
- User management
- Session handling
- Public endpoints:
  - `/login`: Email-based login
  - `/verify-code`: Verify login code
  - `/health`: Service health check

### Order Service (Port 8082)
- Order management
- Payment processing
- Webhook handling
- Temporal workflow orchestration
- Public endpoints:
  - `/health`: Service health check
- Protected endpoints (require JWT):
  - `/order`: Create and manage orders
  - `/order/:referenceId`: Get order status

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
- `@proyecto26/temporal-workflows`: Temporal workflow definitions

## Data Flow

```mermaid
flowchart LR
    subgraph User Flow
        Login --> CreateOrder
        CreateOrder --> ProcessPayment
        ProcessPayment --> SendEmail
    end

    subgraph System Flow
        A[Auth Service] --> D[(Database)]
        O[Order Service] --> D
        P[Product Service] --> D
        O --> T[Temporal]
        T --> P[Payment Service]
        T --> E[Email Service]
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
- `JWT_SECRET`: Same secret as Auth service
- `STRIPE_SECRET_KEY`: Stripe API key
- `STRIPE_WEBHOOK_SECRET`: Stripe webhook signing secret
- `RESEND_API_KEY`: For email notifications

### Product Service
- `PRODUCT_PORT`: Service port (default: 8083)
- `JWT_SECRET`: Same secret as Auth service

## Transactional email rollout

1. [Verify the sender domain in Resend](https://resend.com/domains) and create a sending key. Set `RESEND_API_KEY`, `EMAIL_FROM` and `EMAIL_FROM_NAME` for auth, order and any generated service with email enabled. Use a simple display name such as `Demo Shop` without commas or address delimiters. Supply the key through deployment secrets. Set `LOGIN_CODE_SECRET` in auth only.
2. Drain in-flight login email activities before switching providers. Keep the previous image and credentials available during verification. Deploy the updated services together and keep sender settings, templates and the login secret stable across retries.
3. Sign in with a controlled test inbox. Confirm the displayed sender, subject and six-digit code. Verify that code in the same session. Confirm a fresh login starts another delivery. Retire previous credentials only after this check succeeds.
4. If delivery or verification fails, pause new login requests, drain sends, restore the prior images and environment, then repeat the inbox check. Ask affected users to start a fresh login.

The auth activity derives the code from the login secret, recipient and Temporal run and activity IDs. Its [Resend idempotency key](https://resend.com/docs/dashboard/emails/idempotency-keys) uses the same run and activity IDs across attempts. The footer year comes from the initial schedule time to keep the request stable through a year boundary. Rotate the login secret only after pending sends finish.

## Health Monitoring
Both services implement health checks that monitor:
- Database connectivity
- Memory usage (heap and RSS)
- External service dependencies 