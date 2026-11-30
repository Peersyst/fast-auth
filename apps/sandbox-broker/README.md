# Sandbox broker

Lets any dApp sign users in with NEAR Auth from its own domain, with no Auth0 client of its own and no permission. It is meant for hackathons, demos and PoCs. Every dApp shares one Auth0 client on the sandbox tenant, `login.testnet.fast-auth.com`, and the broker, `sandbox.auth.near.org`, is the callback they sign in through.

To the dApp, the broker is an Auth0 domain: it answers the calls `auth0-spa-js` makes. The dApp keeps the tenant as the issuer of its tokens:

```ts
new Auth0Client({
    domain: "sandbox.auth.near.org",
    clientId: "np8paqIpMWmNbzT4xAvOOapZBjsOpptl",
    issuer: "https://login.testnet.fast-auth.com/",
});
```

| Endpoint | |
| --- | --- |
| `GET /authorize` | Starts the broker's own sign-in with Auth0. It passes on the dApp's `scope`, `audience`, `nonce` and signing payload, and forces the login screen when there is nothing to sign. A silent sign-in, `prompt=none`, cannot get past that screen, so the broker answers it at once with `login_required` and keeps nothing. |
| `GET /callback` | Redeems Auth0's code with the broker's own PKCE verifier and hands the dApp a one-time code of its own: by redirect, or by `postMessage` for popups. |
| `POST /oauth/token` | Redeems that code for Auth0's tokens, if the dApp's PKCE verifier matches. |
| `GET /v2/logout` | Sends the user back to `returnTo`, if it is on the site they came from. Otherwise it shows a signed-out page. It does not end the user's session on the tenant: see [Signing out](#signing-out). |
| `GET /livez`, `GET /readyz` | Probes, like the console API's. The broker has no dependency to check, so both answer `ok`. |

Sign-ins and codes live in memory for 10 minutes, on a single replica. A callback for a sign-in it no longer keeps cannot reach the dApp, so the user gets a page that tells them to close the window and try again.

Auth0 checks `returnTo` against a client's allowed logout URLs. The broker serves any dApp and has no such list, so it compares `returnTo` with the `Referer` header: `auth0-spa-js` navigates to `/v2/logout` from the dApp's page, so the two share an origin. A link to the broker from an email or another site does not, and cannot send the user on to a site its author picked. A dApp that sends no `Referer` leaves its users on the signed-out page.

A sign-in that fails follows the same rule. An error asks nothing of the user, so with `prompt=none` or a made-up `audience` a link to the broker would lead straight to any `redirect_uri`. The broker redirects there with an error only if the `Referer` of the `/authorize` request has that URI's origin. Otherwise the user gets a page that tells them to go back to the app, which also happens on a dApp that sends no `Referer`. This stops a link to `/authorize` from sending a user to a site its author picked. It does not stop a script that sends `/authorize` itself with a forged `Referer`: the `/callback` link for that sign-in redirects one user to its `redirect_uri` with an error, once, within 10 minutes. A code still goes to any `redirect_uri`, as the user signed in for it, and a popup's answer is a `postMessage` that only the dApp's origin can read.

## Signing out

`/v2/logout` does not end the user's Auth0 session on the sandbox tenant, which Auth0 keeps on its own domain, and the wallet's sign-out does not call the broker at all. A sign-in that only identifies the user always shows the login screen, so it never reuses that session. A signing request does: while the session lasts, it goes straight to the consent form with no login. What bounds this is the wallet, which sends a signing request only for a dApp it holds a session for. Once the user signs out of a dApp there, that dApp must sign them in again, on the login screen, before it can ask them to sign.

## Testnet trade-offs

Every sandbox dApp signs in through the one shared client, so the login and consent screens show that client's name, "Example", whatever the dApp. The dApps also share one audience, so an API cannot tell an access token one sandbox dApp got from another's. Both are fine for testnet demos and are why the broker must never run on the production tenant.

## Behind the load balancer

## The Auth0 client

The broker reuses the examples' shared testnet client, `np8paqIpMWmNbzT4xAvOOapZBjsOpptl`, so the sandbox tenant needs no new client. It is a Single Page Application with no secret, already authorized on the signing API, and the broker redeems codes with PKCE.

The one change it needs is `https://sandbox.auth.near.org/callback` among its **Allowed Callback URLs**.

Its id is `AUTH0_CLIENT_ID`. Everything else is a default in `src/config`.

## Running it

Copy `.env.example` to `.env`, then run `pnpm start` and `pnpm test`. That client also allows `http://localhost:3000/callback`, so the broker runs locally with the same id.
