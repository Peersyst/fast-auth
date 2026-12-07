---
"@fast-auth-near/react-sdk": minor
---

add an optional `relayerUrl` prop to `FastAuthProvider` in place of the hardcoded localhost relayer; without it, the signer's `signAndSendTransaction`, `signAndSendDelegateAction` and `createAccount` throw `RELAYER_NOT_CONFIGURED`
