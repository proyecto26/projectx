import {
  index,
  layout,
  prefix,
  type RouteConfig,
  route,
} from "@react-router/dev/routes";

export default [
  route("admin-access", "./routes/admin-access.ts"),
  route("catalog-page", "./routes/catalog-page.ts"),
  route("catalog-search", "./routes/catalog-search.ts"),
  route("manifest.webmanifest", "./routes/manifest.ts"),
  route("photo-search", "./routes/photo-search.ts"),
  layout("./routes/layouts/auth-layout.tsx", [
    route("login", "./routes/login.tsx"),
  ]),

  layout("./routes/layouts/root-layout.tsx", [
    index("./routes/home.tsx"),
    route("*", "./routes/$.tsx"),

    // Auth routes
    route("logout", "./routes/logout.tsx"),

    // Checkout + Email templates (dynamic)
    route("checkout/:referenceId", "./routes/checkout.tsx"),
    route("email/:template", "./routes/email.tsx"),

    // Marketplace & product
    route("marketplace", "./routes/marketplace.tsx"),
    route("product/:id", "./routes/product.$id.tsx"),

    // Orders
    route("orders", "./routes/order/history.tsx"),
    ...prefix("order/:orderId", [
      route("detail", "./routes/order/detail.tsx"),
      route("history", "./routes/order/legacy-history.ts"),
      route("summary", "./routes/order/summary.tsx"),
      route("confirmation", "./routes/order/confirmation.tsx"),
    ]),

    // Profile
    route("profile", "./routes/profile.tsx"),

    // Legal
    route("terms", "./routes/terms.tsx"),
    route("privacy", "./routes/privacy.tsx"),
    route("credits", "./routes/credits.tsx"),
  ]),

  // Admin
  layout("./routes/admin/layout.tsx", [
    ...prefix("admin", [
      route("/", "./routes/admin/index.tsx"),
      route("orders", "./routes/admin/orders.tsx"),
      route("products", "./routes/admin/products.tsx"),
      route("customers", "./routes/admin/customers.tsx"),
    ]),
  ]),
] satisfies RouteConfig;
