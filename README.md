# SendVia me (Email your reMarkable)

[sendvia.me](https://sendvia.me) lets you email documents to your reMarkable tablet. Register an
account, connect your tablet with a one-time code, and you get a unique delivery address such as
`amber-falcon-river-maple-quartz@in.sendvia.me`. Anything you send there from your account's email
address turns up on your tablet.

> This is an independent project and is not affiliated with, endorsed by, or connected to
> reMarkable AS.

## Features

- Account registration with email verification, login and logout
- Connect one or more reMarkable tablets with a one-time code from
  [my.remarkable.com](https://my.remarkable.com/device/mobile/connect); each one gets its own
  unique delivery address
- **PDF and EPUB attachments** are uploaded as they are
- **HTML emails (newsletters etc.) and attached `.html` files** are cleaned up with Mozilla
  Readability and turned into a tidy EPUB article. Plain-text emails become EPUBs too
- Recent delivery history on the dashboard, plus a bounce message to the sender when delivery fails
- Reconnect a tablet (when the reMarkable token is revoked) and keep the same address

## Architecture

All of it runs on one Cloudflare Worker:

```mermaid
flowchart LR
  Browser -->|"/ (SPA)"| Assets["Workers Static Assets (./dist)"]
  Browser -->|"/api/*"| Hono["Hono API (src/app.ts)"]
  Mail["Sender's mail server"] -->|"*@in.sendvia.me"| ER["Cloudflare Email Routing"]
  ER -->|"email() handler"| EH["src/email-handler.ts"]
  Hono --> D1[("D1: users, devices, deliveries")]
  EH --> D1
  EH -->|"PDF / EPUB"| RM["reMarkable cloud (rmapi-js over fetch)"]
  Hono -->|"device registration"| RM
  Hono -->|"verification email"| ES["Cloudflare Email Service (send_email)"]
```

| Path | Purpose |
| --- | --- |
| `src/worker.ts` | Worker entrypoint: `fetch` (Hono) and `email` (Email Routing) |
| `src/app.ts` | JSON API under `/api/*`: auth, CSRF, devices, deliveries |
| `src/email-handler.ts` | Inbound email: recipient lookup, sender authorization, conversion, upload |
| `src/lib/crypto.ts` | Web Crypto PBKDF2 password hashing, timing-safe compare, HMAC |
| `src/lib/session.ts` | HMAC-signed session cookies and signed double-submit CSRF tokens |
| `src/lib/mime.ts` | Dependency-free MIME parser (multipart, base64/QP, RFC 2047/2231) |
| `src/lib/article.ts` | Readability + linkedom article extraction and XHTML sanitising |
| `src/lib/epub.ts` | Store-only ZIP writer and EPUB 3 builder |
| `src/remarkable.ts` | reMarkable cloud client (wraps fetch-based `rmapi-js`) |
| `src/db.ts` | Typed D1 queries |
| `migrations/` | D1 schema migrations |
| `client/` | React + Vite + Tailwind/shadcn UI, built into `./dist` |

### Security model

- **Passwords** are hashed with PBKDF2-SHA256 (100,000 iterations, the Workers maximum, with a
  16-byte random salt) and checked with a constant-time comparison. Unknown accounts still go
  through a dummy hash so login timing doesn't reveal them.
- **Sessions** are stateless `__Host-sendvia_session` cookies: `HttpOnly; Secure; SameSite=Lax`,
  signed with HMAC-SHA256 using `SESSION_SECRET`, and valid for 30 days.
- **CSRF**: every state-changing `/api` request needs a matching `X-CSRF-Token` header and
  `__Host-sendvia_csrf` cookie. The token is HMAC-signed, so it can't be planted. Requests whose
  `Origin` (or `Sec-Fetch-Site`) is cross-site are rejected.
- **Inbound email authorization**: a message is accepted only when the SMTP envelope sender
  (`message.from`, which Email Routing sets and headers can't forge) is the device owner's
  *verified* account email. Anything else is rejected at SMTP time.
- **Rate limiting** on login, registration, verification resends and device registration uses
  the Workers Rate Limiting binding.
- reMarkable device tokens are stored only in D1 and never returned by the API. Verification
  tokens are stored as SHA-256 hashes.
- Static assets are served with a strict CSP and other security headers (`client/public/_headers`).

## Local development

Requirements: Node.js 22+.

```sh
npm ci
cp .dev.vars.example .dev.vars        # then set SESSION_SECRET (openssl rand -base64 48)
npm run db:migrate:local              # creates the local D1 database
npm run dev                           # builds the SPA and starts wrangler dev on :8787
```

- `npm run dev:client` runs Vite with hot reload and proxies `/api` to the Worker on `:8787`.
- Verification emails aren't sent in local dev. Wrangler writes them to `.wrangler/tmp/email/…`
  and logs the path.
- To test inbound mail locally:

  ```sh
  printf 'From: you@example.com\r\nTo: <address>@in.sendvia.me\r\nSubject: hi\r\nMessage-ID: <1@example.com>\r\n\r\nhello\r\n' \
    | curl -X POST --data-binary @- "http://localhost:8787/cdn-cgi/handler/email?from=you@example.com&to=<address>@in.sendvia.me"
  ```

### Scripts

| Script | What it does |
| --- | --- |
| `npm run typecheck` | Type-checks the Worker/tests and the client separately |
| `npm test` | Vitest inside workerd via `@cloudflare/vitest-pool-workers` (real D1, migrations applied) |
| `npm run build` | Builds the SPA into `./dist` |
| `npm run deploy:dry-run` | Builds, then runs `wrangler deploy --dry-run` |
| `npm run cf-typegen` | Regenerates `worker-configuration.d.ts` after changing `wrangler.jsonc` |

## Provisioning on Cloudflare

These steps only need doing once per account. Run them from the repo root once you've
authenticated with `npx wrangler login` or set `CLOUDFLARE_API_TOKEN`.

1. **Create the D1 database** and paste the printed `database_id` into `wrangler.jsonc`:

   ```sh
   npx wrangler d1 create sendvia-me
   ```

2. **Apply the schema** to the remote database:

   ```sh
   npx wrangler d1 migrations apply DB --remote
   ```

3. **Set the session secret** (at least 32 random characters). This creates a new Worker version:

   ```sh
   openssl rand -base64 48 | npx wrangler secret put SESSION_SECRET
   ```

4. **Enable Email Sending** for verification mail from `noreply@sendvia.me`. This adds the
   SPF/DKIM records:

   ```sh
   npx wrangler email sending enable sendvia.me
   ```

5. **Deploy** the Worker and static assets:

   ```sh
   npm run deploy
   ```

   Then attach the domain. Either uncomment the `routes` custom-domain entry in `wrangler.jsonc`,
   or go to Dashboard → Workers & Pages → `sendvia-me` → Settings → Domains & Routes and add
   `sendvia.me`.

6. **Route inbound email to the Worker.** Dashboard → your zone → Email → Email Routing:
   - Enable Email Routing for the delivery domain `in.sendvia.me` (add it as a subdomain if
     prompted; Cloudflare creates the MX/TXT records).
   - Under **Routing rules → Catch-all address**, choose **Send to a Worker** → `sendvia-me`, and
     enable it.
   - The Worker rejects unknown addresses and unauthorized senders itself, so the catch-all is
     safe.

7. **reMarkable cloud configuration.** You don't need an API key. Each user links their own
   tablet with a one-time code, and the long-lived device token is stored in D1 (`devices.device_token`).
   The endpoints are set in `wrangler.jsonc` `vars` and default to the values `rmapi-js` uses:
   - `REMARKABLE_AUTH_HOST`: token service (`https://webapp-prod.cloud.remarkable.engineering`)
   - `REMARKABLE_RAW_HOST`: sync/storage service (`https://eu.tectonic.remarkable.com`)

   Override these only if reMarkable moves its endpoints or you run a compatible cloud such as rmfakecloud.

### Configuration reference

| Name | Kind | Description |
| --- | --- | --- |
| `DB` | D1 binding | Users, devices and delivery log |
| `ASSETS` | Static assets | The built SPA in `./dist` (SPA fallback; `/api/*` runs the Worker first) |
| `EMAIL` | `send_email` binding | Sends verification emails |
| `AUTH_RATE_LIMITER` | Rate limit binding | 10 requests per minute per IP and action |
| `SESSION_SECRET` | Secret | HMAC key for sessions and CSRF tokens (≥ 32 chars) |
| `APP_URL` | Var | Public origin used in verification links (`https://sendvia.me`) |
| `EMAIL_DOMAIN` | Var | Domain for generated delivery addresses (`in.sendvia.me`) |
| `MAIL_FROM` / `MAIL_FROM_NAME` | Var | Sender of verification emails |
| `REMARKABLE_AUTH_HOST` / `REMARKABLE_RAW_HOST` | Var | reMarkable cloud endpoints |
| `MAX_ATTACHMENTS_PER_EMAIL` | Var | Max documents uploaded per email (default 10) |

### Migrating from the Replit deployment

The old Express/Postgres app hashed passwords with scrypt and stored data in Neon Postgres.
Nothing is migrated automatically. Users re-register and reconnect their tablets, which gives
them new delivery addresses.

## License

MIT
