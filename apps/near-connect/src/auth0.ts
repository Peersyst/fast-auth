import { sha256 } from "@noble/hashes/sha2";

import type { Signer } from "./config";

// Not @auth0/auth0-spa-js, which needs a real popup handle and an origin that the sandbox lacks.

const POPUP_WIDTH = 480;
const POPUP_HEIGHT = 720;
const TOKEN_EXCHANGE_TIMEOUT_MS = 30_000;

interface Auth0Tokens {
    accessToken: string;
    idToken: string;
}

interface AuthorizeParams {
    scope: string;
    audience?: string;
    extraParams?: Record<string, string>;
    popupBlockedPrompt: { title: string; button: string };
    prompt?: "login";
}

/**
 * Encodes bytes as unpadded base64url.
 * @param bytes The bytes to encode.
 * @returns The encoded string.
 */
const base64UrlEncode = (bytes: Uint8Array): string => {
    let binary = "";
    bytes.forEach((byte) => (binary += String.fromCharCode(byte)));
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/**
 * Decodes a JWT's payload without verifying its signature.
 * @param token The JWT.
 * @returns The decoded payload.
 */
export const decodeJwt = <T>(token: string): T => {
    let claims: unknown;
    try {
        claims = JSON.parse(Buffer.from(token.split(".")[1], "base64").toString());
    } catch {
        claims = undefined;
    }
    if (typeof claims !== "object" || claims === null) throw new Error("NEAR Auth returned a token that is not a JWT");
    return claims as T;
};

/**
 * Builds the window features that center the Auth0 popup over the dapp.
 * @returns The window features.
 */
const popupFeatures = () => {
    const left = window.selector.screenX + (window.selector.outerWidth - POPUP_WIDTH) / 2;
    const top = window.selector.screenY + (window.selector.outerHeight - POPUP_HEIGHT) / 2;
    return `width=${POPUP_WIDTH},height=${POPUP_HEIGHT},top=${top},left=${left},resizable,scrollbars=yes,status=1`;
};

/**
 * Opens the Auth0 popup and waits for its authorization response.
 * @param url The authorize URL.
 * @param state The state the response must echo.
 * @param popupBlockedPrompt The prompt shown when the browser blocks the popup.
 * @param closedMessage The error reported when the popup closes without a response.
 * @returns The authorization code.
 */
const requestCode = async (
    url: string,
    state: string,
    popupBlockedPrompt: AuthorizeParams["popupBlockedPrompt"],
    closedMessage: string,
): Promise<string> => {
    let popup = window.selector.open(url, "_blank", popupFeatures());

    // The browser blocked the popup, so ask for a click inside the sandbox and retry within its gesture.
    if (!(await popup.windowIdPromise)) {
        await window.selector.ui.whenApprove(popupBlockedPrompt);
        popup = window.selector.open(url, "_blank", popupFeatures());
        // Some hosts never report a window, so asking again would loop forever.
        if (!(await popup.windowIdPromise)) throw new Error("NEAR Auth cannot open its sign-in window here");
    }

    try {
        return await new Promise<string>((resolve, reject) => {
            const stop = () => {
                window.removeEventListener("message", onMessage);
                clearInterval(closeWatcher);
            };

            const onMessage = (event: MessageEvent) => {
                const { type, response } = event.data ?? {};
                if (type !== "authorization_response" || response?.state !== state) return;

                stop();
                if (response.error) reject(new Error(response.error_description || response.error));
                else if (typeof response.code !== "string") reject(new Error("NEAR Auth returned no authorization code"));
                else resolve(response.code);
            };

            const closeWatcher = setInterval(() => {
                if (!popup.closed) return;
                stop();
                reject(new Error(closedMessage));
            }, 300);

            window.addEventListener("message", onMessage);
        });
    } finally {
        void popup.close();
    }
};

/**
 * Runs the Auth0 authorization code flow with PKCE.
 * @param signer Where the user signs in.
 * @param params The authorize request options.
 * @returns The tokens Auth0 issued.
 */
export const authorize = async (signer: Signer, params: AuthorizeParams): Promise<Auth0Tokens> => {
    // 32 random bytes each, as RFC 7636 recommends for the verifier.
    const codeVerifier = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
    const codeChallenge = base64UrlEncode(sha256(new TextEncoder().encode(codeVerifier)));
    const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));

    const dappOrigin = new URL(window.selector.location).origin;
    const url = new URL(`${signer.authUrl}/authorize`);
    url.searchParams.set("client_id", signer.clientId);
    url.searchParams.set("redirect_uri", dappOrigin);
    url.searchParams.set("response_type", "code");
    // The wallet's iframe cannot read the popup's url, so the response is posted to the dapp instead.
    url.searchParams.set("response_mode", "web_message");
    url.searchParams.set("state", state);
    url.searchParams.set("scope", params.scope);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    if (params.audience) url.searchParams.set("audience", params.audience);
    if (params.prompt) url.searchParams.set("prompt", params.prompt);
    Object.entries(params.extraParams ?? {}).forEach(([key, value]) => url.searchParams.set(key, value));

    // Auth0 shows its error for an origin the dapp's client does not allow inside the popup and posts nothing, so the
    // closed popup is all the wallet sees. The shared sandbox client is not the dapp's, so it has nothing to check.
    const closedMessage = signer.dappClient
        ? `User closed the NEAR Auth window. If it showed an error, check that ${dappOrigin} is an allowed callback URL and an allowed web origin of Auth0 client ${signer.clientId}.`
        : "User closed the NEAR Auth window";
    const code = await requestCode(url.toString(), state, params.popupBlockedPrompt, closedMessage);

    const response = await fetch(`${signer.authUrl}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            grant_type: "authorization_code",
            client_id: signer.clientId,
            redirect_uri: dappOrigin,
            code_verifier: codeVerifier,
            code,
        }),
        signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
    }).catch((error) => {
        throw new Error(error.name === "TimeoutError" ? "NEAR Auth sign-in timed out" : "NEAR Auth sign-in is unreachable");
    });

    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error_description || body?.error || "NEAR Auth token exchange failed");

    if (typeof body?.access_token !== "string" || typeof body?.id_token !== "string") throw new Error("NEAR Auth returned no tokens");

    return { accessToken: body.access_token, idToken: body.id_token };
};
