// Fail before loading the Stripe client or starting the Temporal worker.
if (
  process.env.ALLOW_LIVE_PAYMENTS !== "false" ||
  !/^sk_test_[a-zA-Z0-9]{16,}$/.test(process.env.STRIPE_SECRET_KEY ?? "") ||
  !/^whsec_[a-zA-Z0-9]{16,}$/.test(process.env.STRIPE_WEBHOOK_SECRET ?? "")
) {
  throw new Error(
    "Mobile QA requires Stripe test credentials and a webhook secret",
  );
}
