# Profile QA · #87

I used the production web build on loopback with an isolated PostgreSQL database, migrations and the compiled Nest UserModule and AuthModule. The harness used the application's JWT strategy and validation pipe with the auth prefix. All buyers and addresses were fictional. I issued a local signed session for the browser. The email challenge, deployed staging and physical devices are outside these results.

## Automated checks

From the repository root with the development environment set up, run the following commands.

```sh
pnpm turbo run build --filter=web... --filter=auth...
pnpm turbo run typecheck --filter=web
pnpm --filter auth test --runInBand
```

Build and typecheck passed. All nine auth tests passed, including the account, validation and duplicate username regressions.

## Repeat the local checks

Use two active test accounts with distinct usernames and one suspended test account in an isolated database. In the browser, sign in as the first buyer. For direct requests use the corresponding test bearer token against the auth service.

| Check | Observed |
| --- | --- |
| GET and PATCH /auth/user | Anonymous 401, suspended 403, active 200. A GET with mismatched subject and email returned 404. |
| PATCH invalid input | Unknown status field, invalid username and oversized city or postcode returned 400. A duplicate username returned 409. |
| PATCH followed by GET | A null username cleared it. Whitespace around the name was removed. |
| Open /profile as guest, then with a session | Guest redirected to login. Signed-in GET returned private, no-store. Invalid CSRF submission returned 403. |
| Submit the second buyer’s username, then correct it and edit name and phone | Conflict visible. Successful save persisted on reload. |
| Open Address, edit street, city, country and postcode, save and reload | Confirmation appeared. The reloaded city and database row matched. The previous name was preserved and the postcode kept its leading zero. |
| Open Security, switch theme and search for marble | Sign-out link visible. Search opened in a mobile dialog, Escape closed it, and resubmission navigated to /marketplace?search=marble. Desktop used inline search. |

I ran the browser checks in Chromium at 320×844, 390×844 and 1440×960 with no horizontal overflow. Search checks stop at navigation. They do not evaluate catalog results. The account supports one address. It has no password or additional saved-address endpoint.

[Personal info](px87-390-personal.png) · [Search dialog](px87-390-search.png) · [Address after saving](px87-1440-address.png)
