# Mobile marketplace QA

Use this checklist for [buyer playtesting](https://github.com/proyecto26/projectx/issues/69) and [PWA readiness](https://github.com/proyecto26/projectx/issues/77). Start in a browser. Record installed mode separately. A home-screen shortcut alone does not demonstrate offline support.

## Check the deployed build

Record the deployed SHA. Inspect the manifest link, launch icons and service worker registration over HTTPS. For builds containing [#81](https://github.com/proyecto26/projectx/pull/81), expect standalone launch at `/marketplace` and a retry screen for a failed catalog or product navigation once the worker controls the page. Record a first visit without a registered worker separately.

## Run the buyer journey

Use an HTTPS test deployment with a disposable account and test transactions disabled. Verify access to `/marketplace` before measuring the app. Record access gateway failures separately. Use the same seeded product with status `Available` throughout.

| Step | Action | Pass criteria |
| --- | --- | --- |
| 1 | Open at 320 and 390 CSS px, then repeat at 768 and 1360. | Search and cart remain reachable. Product names and prices fit without horizontal page scrolling. |
| 2 | Type a query, open filters with the keyboard visible, change category and sort, then rotate. | The keyboard covers no focused field or required action. Closing returns focus to the trigger. A width change keeps the selection. |
| 3 | Open a product, set quantity, add once and inspect the cart. Return using Back. | The subtotal matches the quantity. The purchase bar clears the home indicator. Back restores the query, filters and position. |
| 4 | Increase text size, switch theme and enable reduced motion. | Controls have 44 × 44 CSS px targets. Focus is visible. No required information depends on motion or color alone. |
| 5 | Interrupt connectivity during a product read in an open tab. Reconnect and retry. | A failed read offers a way back and an explicit retry. Restore the selected product and quantity. No cart mutation occurs on reconnect. |
| 6 | Simulate a lost checkout response with a test double. | Show an uncertain status until the server confirms the outcome. Reconnect never resubmits the purchase. Do not use a real payment. |

## Installed mode

1. Inspect the manifest and icon responses on the authenticated staging origin. Verify each asset returns the expected content type and image size. Confirm the configured name, icon, launch URL and scope match the deployed storefront.
2. Add to the home screen on iOS Safari and Android Chrome. Launch from the icon. Record the actual display mode and first route. Check the status bar, home indicator, notch, landscape orientation and the in-app way back when browser controls are absent.
3. Background and resume during sign-in, then test a fresh launch with an expired session. Check that returning from authentication restores the intended product and that signing out hides private information after Back and relaunch.
4. Close the app, disconnect and launch again. Record the browser fallback or app recovery screen separately from step 5. Mark unsupported startup as a gap. Inspect app-managed caches for private responses without saving their contents. Never cache codes, session data, orders or checkout responses.

## Evidence per run

Record build SHA, origin, device, OS, browser version, viewport, mode, theme, step, expected and observed result, and a redacted capture. Use **pass**, **fail**, **blocked** or **untested**. Link failures to the owning issue. Keep any access codes, headers and personal data out of issues.

| Environment | Browser journey | Installed launch | Offline launch |
| --- | --- | --- | --- |
| iPhone / Safari | Untested | Untested | Untested |
| Android / Chrome | Untested | Untested | Untested |
