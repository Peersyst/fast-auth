---
"@fast-auth-near/browser-sdk": minor
"@fast-auth-near/react-sdk": major
---

add an optional `accountConnection`, so a dApp can derive keys and sign on one network and send transactions on another. When you pass a separate `accountConnection`, the signer refuses a transaction whose block hash is not a block on that network, before it asks the user to approve anything. The React SDK also refuses `createAccount`. NEP-413 messages and delegate actions are not checked.

Breaking changes in `@fast-auth-near/react-sdk`:

-   `FastAuthProvider` takes a required `relayerUrl` prop. It used to call `https://localhost:3001/api/relayer/fast-auth`. Pass the base URL of a fast-auth relayer on `network`.
-   `network="testnet"` signs with `fast-auth.testnet` instead of `fast-auth-beta-001.testnet`. The NEAR Auth contract is the predecessor in the MPC key derivation, so an existing testnet user gets a different public key, and so a different implicit account. Move any testnet funds from the old account first.
-   The provider interface matches the JavaScript and React Native providers: `getSignatureRequest()` returns an object with a `signatureRequest` field (those providers return `{ user, signatureRequest }`), and the signer relays `signatureRequest`. A custom provider that returned the `SignatureRequest` itself must now wrap it. `@fast-auth-near/firebase-provider` still returns the bare request, so it does not work with this version.

Fix in `@fast-auth-near/react-sdk`: the relayer request sends `sign_payload` as a JSON array of bytes. A `Uint8Array` used to serialize as an object keyed by index.
