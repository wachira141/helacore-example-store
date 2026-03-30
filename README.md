# HelaCore Example Store

A standalone merchant test app that demonstrates two HelaCore payment-intent integrations:

- `SDK flow`: create an intent on the server, then open the shipped `helacore.js` modal with the returned `checkout_key` and `client_secret`.
- `Custom flow`: create an intent on the server, fetch available payment methods/providers for that intent, then confirm it manually.
- `Manual capture demo`: switch the custom flow to `capture_method=manual` so you can see the payment intent move to `requires_capture`, the charge move to `authorized`, and then capture it explicitly.

The example app loads the versioned local SDK path:

```text
/sdk/v1/helacore.js
```

For merchant production integrations, the equivalent hosted URLs are:

```text
https://api.helacore.com/sdk/v1/helacore.js
https://api.helacore.com/sdk/helacore.js
```

Use the versioned URL when you want to pin a stable SDK major version.

## What This App Demonstrates

- country + currency driven checkout for multi-market commerce
- independent country and currency selectors so you can test pairs like `KE + KES`, `KE + USD`, `GH + GHS`, or `UG + USD`
- pre-intent market discovery with `/api/v1/external/payment-methods?country=...&currency=...`
- server-side payment-intent creation
- manual-capture payment intents and the `authorized -> succeeded` charge lifecycle
- public checkout payment-method discovery via `/api/v1/external/checkout/payment-methods?client_secret=...`
- dynamic checkout forms built from the returned field schema
- charge lookup through `/api/v1/external/charges?payment_intent_id=...`
- webhook receipt logging in a local file

## Requirements

- Node.js 18+
- HelaCore backend reachable from this machine
- A HelaCore app with one active app API key for server-side payment-intent creation and confirmation

## Setup

1. Copy env file:

```bash
cp .env.example .env
```

2. Fill the keys in `.env`:

- `HELACORE_SERVER_API_KEY`
  Use the full app API key that your backend should use for `/external/payment-intents`.

Important:
- the value must be the full `pk_test_...` or `pk_live_...` credential returned when the key is created
- do not use masked values
- do not use legacy `ak_*` or app-secret values

3. Make sure your HelaCore backend is running.

4. In the HelaCore dashboard, set the app `Website URL` to:

```text
http://localhost:4300
```

Browser and SDK checkout requests are restricted to that configured origin.

5. Start the example app:

```bash
node server.js
```

6. Open:

```text
http://localhost:4300
```

## Webhooks

The local webhook endpoint is:

```text
http://localhost:4300/webhooks/helacore
```

If you want real webhook delivery from a local machine, expose this app with a tunnel such as `ngrok` and set the HelaCore app webhook URL to the public tunnel URL.

Webhook events are written to:

```text
data/webhooks.ndjson
```

## Important Notes

- This app resolves market support before intent creation through:

```text
/api/v1/external/payment-methods?country=KE&currency=KES
```

- It then uses the intent-scoped checkout discovery endpoint for provider availability and dynamic field rendering:

```text
/api/v1/external/checkout/payment-methods?client_secret=pi_xxxxx_secret_yyyyy
```

- The browser or SDK uses the public `checkout_key` returned by payment intent creation, and the `client_secret` scopes that request to one payment intent.

- Amounts entered in the UI are customer-facing amounts. The server converts them to minor units before calling HelaCore.
