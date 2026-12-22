# kittyServer - ${V11.01}

Backend for [https://kittycrypto.gg](https://kittycrypto.gg) 🐾

---

## Overview

`kittyServer` is the self-hosted backend that powers the services behind [kittycrypto.gg](https://kittycrypto.gg). Built using TypeScript and powered by `ts-node`, this server handles requests, logic, and communication for the platform.

---

## Features

- Written entirely in TypeScript
- Runs with `ts-node` (no build step needed)
- Designed for self-hosted deployment
- Handles secure user interactions and backend logic
- Lightweight and minimalistic

---

## Development

Install dependencies:

```bash
npm install
```

## Guess Your Country

The HTTPS server registers separate mutex-backed protobuf stores under
`data/guess-your-country/`. Do not serve this directory as static content.

- `POST /guess-your-country/results`: JSON `{"outcome":"completed"}` when a game finishes, or one rating outcome (`correct`, `countryOnly`, `incorrect`, `countryCorrect`). Only counters are persisted; no individual result records. `GET /guess-your-country/results` exposes these totals publicly. Ratings are voluntary, so these are not unique user counts or a measured accuracy benchmark.
- `POST /guess-your-country/feedback`: private consented schema-1 correction with model scores, response types, question prompts, predictions and individually authorised written responses. A successful response contains a withdrawal receipt.
- `POST /guess-your-country/feedback/withdraw`: JSON `{"receipt":"<receipt>"}` removes the original training record.
- `GET /guess-your-country/feedback`: private training export. Set `GUESS_COUNTRY_EXPORT_TOKEN` in the server environment to a strong, randomly generated secret; send it only as an `Authorization: Bearer` header. Export is disabled if unset. Never put the token or raw records in the frontend or source control.

Training entries expire after 180 days and the store retains at most 10,000
records. Expired entries are purged at startup and daily. Use confidential
storage and exports, review for abuse and identifying text before training,
honour withdrawals in any retained exports, and avoid IP/body logging for
these paths in reverse proxies or infrastructure. Public submission rates
are bounded in memory without recording client identities. Anonymous
submissions cannot independently establish unique users or prevent all
deliberate manipulation. Restart the running server after updating the code.
