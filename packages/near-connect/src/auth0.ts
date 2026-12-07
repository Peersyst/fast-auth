import type { Config } from "./config";

// Not @auth0/auth0-spa-js: the sandbox has no origin and no cookies, and opens windows through NEAR Connect.

const POPUP_FEATURES = "width=480,height=720";

/**
 * Encodes bytes as unpadded base64url.
 * @param bytes The bytes.
 * @returns The encoded string.
 */
const base64Url = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");

/**
 * Opens Auth0 in a popup and waits for its answer, which Auth0 posts to the dapp's page and NEAR Connect forwards here.
 * @param url The authorize URL.
 * @param state The state the answer must carry.
 * @returns The authorization code.
 */
const waitForCode = async (url: string, state: string): Promise<string> => {
    let popup = window.selector.open(url, "_blank", POPUP_FEATURES);
    // The browser blocks a popup that does not follow a click, so ask for one.
    if (!(await popup.windowIdPromise)) {
        await window.selector.ui.whenApprove({ title: "Continue with NEAR Auth", button: "Continue" });
        popup = window.selector.open(url, "_blank", POPUP_FEATURES);
    }

    return new Promise((resolve, reject) => {
        const onMessage = ({ data }: MessageEvent) => {
            if (data?.type !== "authorization_response" || data.response?.state !== state) return;
            stop();
            if (data.response.code) resolve(data.response.code);
            else reject(new Error(data.response.error_description ?? data.response.error));
        };
        const timer = setInterval(() => {
            if (!popup.closed) return;
            stop();
            reject(new Error("User closed the NEAR Auth window"));
        }, 500);
        const stop = () => {
            clearInterval(timer);
            window.removeEventListener("message", onMessage);
            popup.close();
        };
        window.addEventListener("message", onMessage);
    });
};

/**
 * Runs Auth0's authorization code flow with PKCE in a popup.
 * @param config Where the user signs in.
 * @param params Extra authorize parameters: scope, audience, and the payload to approve.
 * @returns Auth0's tokens.
 */
export const authorize = async ({ authUrl, clientId }: Config, params: Record<string, string>) => {
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    const state = base64Url(crypto.getRandomValues(new Uint8Array(16)));
    // Auth0 posts its answer to the dapp's page, so the dapp's origin must be an allowed callback of the client.
    const redirectUri = new URL(window.selector.location).origin;

    const query = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        response_mode: "web_message",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
        ...params,
    });
    const code = await waitForCode(`${authUrl}/authorize?${query}`, state);

    const response = await fetch(`${authUrl}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            grant_type: "authorization_code",
            client_id: clientId,
            code,
            code_verifier: verifier,
            redirect_uri: redirectUri,
        }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error_description ?? body.error);
    return body as { access_token: string; id_token: string };
};
