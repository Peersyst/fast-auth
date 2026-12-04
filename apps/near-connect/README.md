# NEAR Auth for NEAR Connect

Social login for NEAR, backed by [fast-auth](https://auth.near.org). The user signs in with Google, Apple, email or a
passkey, and the NEAR MPC network derives the signing key from that identity, so there is no seed phrase and the wallet
holds no key material.

This app builds the executor script NEAR Connect runs in its sandboxed iframe.

## Using it in a dapp

Register an Auth0 client on the production tenant in the NEAR Auth Console and set its ID on the page before NEAR
Connect calls the wallet. The same client serves mainnet and testnet.

```js
window.nearAuth = { clientId: "<the dapp's Auth0 client ID>" };
```

| Network | Client ID set | Signs in on                                                                  | Signs through              | Account on |
| ------- | ------------- | ---------------------------------------------------------------------------- | -------------------------- | ---------- |
| mainnet | yes           | production `login.auth.near.org` with the dapp's client                      | mainnet contracts, relayer | mainnet    |
| testnet | yes           | the same production signer                                                   | mainnet contracts, relayer | testnet    |
| testnet | no            | sandbox `login.testnet.fast-auth.com` through broker `sandbox.auth.near.org` | testnet contracts, staging | testnet    |
| mainnet | no            | none, the call throws before opening any window                              |                            |            |

-   With a client ID the user has the same account on both networks. The FastAuth contract signs any payload, and the
    executor builds testnet transactions from testnet's chain state.
-   The production fast-auth relayer pays the mainnet gas and the MPC deposit of every signature from a dapp's
    client, testnet transactions included.
-   A value that is not a string, a blank one (empty or whitespace-only), or a page without `window.nearAuth`, counts
    as no client ID. A read NEAR Connect refuses, that fails, or that gets no answer in 5 seconds throws
    `NEAR Auth could not read window.nearAuth.clientId: ...` instead of falling back to another tenant.
-   Mainnet and testnet each keep their own sign-in, tied to the tenant that made it. If the dapp's tenant changes,
    the user must sign in again. Signing out on either network signs out of both, because NEAR Connect clears all of
    the wallet's storage.

The dapp's origin must be an allowed callback URL and allowed web origin of its client. Otherwise the user only sees an
Auth0 error in the popup, and the call fails when they close it with a message naming the origin and client.

A `connect-src` Content Security Policy must allow the manifest host, the executor host, the signer's `authUrl` and
relayer, and the RPC and FastNEAR hosts in `src/config.ts`. `Cross-Origin-Opener-Policy: same-origin` breaks the popup.
Use `same-origin-allow-popups`.

The manifest entry needs `executor` set to the script's published URL, `permissions.storage: true`,
`permissions.external: ["nearAuth"]` and `permissions.allowsOpen` with `https://login.auth.near.org` and
`https://sandbox.auth.near.org`.

### Behaviour to expect

-   A new user signs in as the implicit account of their key, which exists once it receives NEAR. Until then signing
    throws `NEAR Auth account <id> has no NEAR on <network> yet. ...`.
-   `signAndSendTransaction` returns a transaction that failed on chain in `status.Failure`, as other NEAR Connect wallets
    do. `signAndSendTransactions` stops at the first failure and returns the outcomes up to it. An error mid-batch names
    the transactions that already executed.
-   Transactions, delegate actions and messages are limited to 1,024 bytes. Overlapping calls can collide on the nonce,
    so send a batch through one `signAndSendTransactions` or `signDelegateActions` call.
-   Sign-in uses the account the indexer lists for the key, asks when it lists several, and uses the implicit account when
    it lists none.
-   `signMessage` and `signInAndSignMessage` sign NEP-413 messages, with no callback URL, and return a base64
    signature. `signInAndSignMessage` keeps the session only once the message is signed.
-   `signDelegateActions` returns the signed delegate actions, borsh-encoded in base64, for the dapp to relay. Each is
    valid for 1,000 blocks after it is built, about ten minutes on mainnet.
-   Every approval opens the Auth0 consent screen for its kind: transaction, NEP-413 message or delegate action.

## Maintaining it

```sh
pnpm install --frozen-lockfile
npx turbo run lint check-types test build --filter=near-connect
```

### Releasing

The script is not committed, published by CI, or served by the relayer. CI only checks that it builds. To release it:

1. From a tagged commit, run `pnpm --filter=near-connect build` without `NEAR_AUTH_TESTNET_AUTH_URL` set. It writes
   `apps/near-connect/dist/near-connect.js`.
2. Upload that file to S3 or a CDN, served over HTTPS with `Access-Control-Allow-Origin: *`,
   `Content-Type: application/javascript`, and a short cache, or under a new versioned URL per release.
3. Point the `executor` field of the NEAR Connect manifest entry at that URL.

NEAR Connect caches the script per manifest `version` and refreshes it in the background, so the first call after a
release may still run the previous build.

### What the relayer needs

The relayer allows any origin, including the sandbox's `null`, to `POST /api/relayer/fast-auth/sign-tx` in every
environment. In production its other routes allow no CORS. Each relayer needs `NEAR_GUARD_ID`
(`jwt#https://<auth0Domain>/`), `NEAR_ISSUER` (`https://<auth0Domain>/`) and `NEAR_FAST_AUTH_CONTRACT_ID` for its tenant.
In production it refuses to start without the first two.

### Local development

To try a build in a browser, use NEAR Connect's example app (`yarn start` in its `example` folder). Copy
`dist/near-connect.js` into `example/public`, so the example serves it under `/near-connect/near-connect.js`. In that
repo's `repository/manifest.json`, which `yarn start` copies into the example, point the `near-auth` entry's `executor`
at that URL and bump its `version` after every rebuild, because NEAR Connect caches the script per version. For the
client ID path, set `window.nearAuth = { clientId }` in the example. To sign in through a local broker, build with
`NEAR_AUTH_TESTNET_AUTH_URL` and add its origin to `allowsOpen`. Do not upload that build.
