// A network-only worker. The fallback is part of the installed script.
// Never intercept writes, Router data requests, auth, orders or checkout.
self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.mode !== "navigate") return;
  const url = new URL(request.url);
  if (
    url.origin !== self.location.origin ||
    !/^\/(marketplace|product\/\d+)\/?$/.test(url.pathname)
  )
    return;

  event.respondWith(
    fetch(request).catch(
      () =>
        new Response(
          `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reconnect to the store</title>
<style>
body{color-scheme:light dark;margin:0;background:Canvas;color:CanvasText;font:1rem system-ui;display:grid;min-height:100dvh;place-content:center;text-align:center}
main{padding:24px}h1{font-size:1.6rem}a{display:inline-block;padding:14px 32px;border-radius:12px;background:#0f766e;color:white;font-weight:600}
</style></head><body><main><h1>Connection lost</h1>
<p>Check your connection and try again.</p>
<a href="">Try again</a></main></body></html>`,
          {
            status: 503,
            headers: {
              "Content-Type": "text/html;charset=UTF-8",
              "Cache-Control": "no-store",
              "Content-Security-Policy":
                "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
            },
          },
        ),
    ),
  );
});
