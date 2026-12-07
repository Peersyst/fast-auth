# NEAR Auth for NEAR Connect

The executor script [NEAR Connect](https://github.com/hot-dao/near-selector) runs in its sandboxed iframe for the NEAR Auth wallet. Users sign in with NEAR Auth, and the NEAR MPC network signs for them through the relayer.

| Network | Signs in on                                                      | Signs with                                                     |
| ------- | ---------------------------------------------------------------- | -------------------------------------------------------------- |
| testnet | the sandbox, through `sandbox.auth.near.org`, open to every dapp | `fast-auth.testnet`, `v1.signer-prod.testnet`, staging relayer |
| mainnet | `login.auth.near.org`, with the dapp's own Auth0 client          | `fast-auth.near`, `v1.signer`, production relayer              |

On mainnet the dapp sets its Auth0 client ID, from the NEAR Auth Console, before it connects. Its origin must be an allowed callback URL and an allowed web origin of that client.

```js
window.nearAuth = { clientId: "<the dapp's Auth0 client ID>" };
```

The wallet signs in as the first account the FastNEAR indexer lists for the user's key, or else as the key's implicit account. It supports `signIn`, `signOut`, `getAccounts`, `signMessage` (NEP-413), `signAndSendTransaction` and `signAndSendTransactions`. Every signature opens the NEAR Auth consent screen.

## Manifest entry

```json
{
    "id": "near-auth",
    "type": "sandbox",
    "executor": "https://auth.near.org/near-connect.js",
    "permissions": {
        "storage": true,
        "external": ["nearAuth"],
        "allowsOpen": ["https://sandbox.auth.near.org", "https://login.auth.near.org"]
    },
    "features": {
        "signMessage": true,
        "signTransaction": false,
        "signAndSendTransaction": true,
        "signAndSendTransactions": true,
        "signInWithoutAddKey": true,
        "signInAndSignMessage": false,
        "signInWithFunctionCallKey": false,
        "signDelegateActions": false,
        "mainnet": true,
        "testnet": true
    }
}
```

## Building and serving

```sh
pnpm --filter near-connect build
```

It writes `dist/near-connect.js`. The landing serves it at `https://auth.near.org/near-connect.js`, with `Access-Control-Allow-Origin: *`: its build copies the file into `public/`, so it ships with every landing deploy. `npx turbo run build --filter=landing` builds this package first, and in Docker the base image bundles it.
