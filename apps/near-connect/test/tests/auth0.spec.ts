import { createHash } from "node:crypto";

import { authorize, decodeJwt } from "../../src/auth0";
import type { Signer } from "../../src/config";
import { json, mockFetch, resolveFor, stubFetch } from "../mocks";

type Listener = (event: { data: unknown }) => void;

const prompt = { title: "Sign in with NEAR Auth", button: "Continue" };
const listeners = new Set<Listener>();
const popup = { closed: false, windowIdPromise: Promise.resolve<string | null>("w1"), close: jest.fn() };
const open = jest.fn((_url: string) => popup);
const whenApprove = jest.fn(async () => {});

/**
 * Waits for the wallet to open the popup and listen for its response.
 * @returns The authorize URL the popup was opened with.
 */
const popupUrl = async (): Promise<URL> => {
    while (listeners.size === 0) await new Promise((resolve) => setImmediate(resolve));
    return new URL(open.mock.calls.at(-1)![0]);
};

/**
 * Delivers the popup's authorization response, as the host forwards it to the sandbox.
 * @param response The response Auth0 posts.
 */
const respond = (response: object) => {
    listeners.forEach((listener) => listener({ data: { type: "authorization_response", response } }));
};

beforeEach(() => {
    listeners.clear();
    jest.clearAllMocks();
    popup.closed = false;
    Object.assign(window, {
        addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
        removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
    });
    Object.assign(window.selector, { outerWidth: 1000, outerHeight: 800, screenX: 0, screenY: 0, open, ui: { whenApprove } });
});

afterEach(() => jest.useRealTimers());

describe("authorize", () => {
    let config: Signer;

    beforeAll(async () => {
        config = { ...(await resolveFor("mainnet", "client-1")).signer, authUrl: "https://login.example" };
    });

    it("runs the authorization code flow with PKCE and returns the tokens", async () => {
        const calls = mockFetch(() => json({ access_token: "access", id_token: "id" }));
        const tokens = authorize(config, {
            scope: "openid transaction:sign",
            audience: "auth0.jwt.fast-auth.near",
            extraParams: { transaction: "1,2,3" },
            popupBlockedPrompt: prompt,
        });
        const url = await popupUrl();
        const { state, code_challenge: challenge, ...params } = Object.fromEntries(url.searchParams);

        respond({ state: "another-flow", code: "not-this-one" });
        respond({ state, code: "the-code" });

        await expect(tokens).resolves.toEqual({ accessToken: "access", idToken: "id" });
        expect(url.origin + url.pathname).toBe("https://login.example/authorize");
        expect(state).toMatch(/^[\w-]{43}$/);
        expect(params).toEqual({
            client_id: "client-1",
            redirect_uri: "https://dapp.example",
            response_type: "code",
            response_mode: "web_message",
            scope: "openid transaction:sign",
            code_challenge_method: "S256",
            audience: "auth0.jwt.fast-auth.near",
            transaction: "1,2,3",
        });
        const { code_verifier: verifier, ...exchange } = calls[0].body as Record<string, string>;
        expect(calls[0].url).toBe("https://login.example/oauth/token");
        expect(exchange).toEqual({
            grant_type: "authorization_code",
            client_id: "client-1",
            redirect_uri: "https://dapp.example",
            code: "the-code",
        });
        expect(verifier).toMatch(/^[\w-]{43}$/);
        expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
        expect(popup.close).toHaveBeenCalledTimes(1);
    });

    it("forces a fresh login only when asked to", async () => {
        mockFetch(() => json({ access_token: "access", id_token: "id" }));
        const tokens = authorize(config, { scope: "openid", popupBlockedPrompt: prompt, prompt: "login" });
        const url = await popupUrl();

        respond({ state: url.searchParams.get("state"), code: "the-code" });
        await tokens;

        expect(url.searchParams.get("prompt")).toBe("login");
        expect(url.searchParams.has("audience")).toBe(false);
    });

    it("asks for a click and opens the popup again when the browser blocks it", async () => {
        mockFetch(() => json({ access_token: "access", id_token: "id" }));
        open.mockReturnValueOnce({ ...popup, windowIdPromise: Promise.resolve(null) });
        const tokens = authorize(config, { scope: "openid", popupBlockedPrompt: prompt });
        const url = await popupUrl();

        respond({ state: url.searchParams.get("state"), code: "the-code" });

        await expect(tokens).resolves.toEqual({ accessToken: "access", idToken: "id" });
        expect(whenApprove.mock.calls).toEqual([[prompt]]);
        expect(open.mock.calls.map(([opened]) => opened)).toEqual([url.toString(), url.toString()]);
    });

    it("gives up when the host still opens no window after the click", async () => {
        const calls = mockFetch(() => json({ access_token: "access", id_token: "id" }));
        const noWindow = { ...popup, windowIdPromise: Promise.resolve(null) };
        open.mockReturnValueOnce(noWindow).mockReturnValueOnce(noWindow);

        await expect(authorize(config, { scope: "openid", popupBlockedPrompt: prompt })).rejects.toThrow(
            new Error("NEAR Auth cannot open its sign-in window here"),
        );
        expect(whenApprove.mock.calls).toEqual([[prompt]]);
        expect(open).toHaveBeenCalledTimes(2);
        expect(calls).toEqual([]);
    });

    it("reports the error Auth0 answers with", async () => {
        const tokens = authorize(config, { scope: "openid", popupBlockedPrompt: prompt });
        const url = await popupUrl();

        respond({ state: url.searchParams.get("state"), error: "access_denied", error_description: "User denied the request" });

        await expect(tokens).rejects.toThrow("User denied the request");
    });

    it("names the origin and client to check when the user closes the popup of the dapp's own client, which is all a wrong origin leaves", async () => {
        jest.useFakeTimers();
        const rejection = expect(authorize(config, { scope: "openid", popupBlockedPrompt: prompt })).rejects.toThrow(
            new Error(
                "User closed the NEAR Auth window. If it showed an error, check that https://dapp.example is an allowed " +
                    "callback URL and an allowed web origin of Auth0 client client-1.",
            ),
        );
        popup.closed = true;

        await jest.advanceTimersByTimeAsync(300);

        await rejection;
    });

    it("reports a code Auth0 refuses to exchange", async () => {
        mockFetch(() => json({ error: "invalid_grant", error_description: "Invalid authorization code" }, 403));
        const tokens = authorize(config, { scope: "openid", popupBlockedPrompt: prompt });
        const url = await popupUrl();

        respond({ state: url.searchParams.get("state"), code: "the-code" });

        await expect(tokens).rejects.toThrow("Invalid authorization code");
    });

    it.each([
        ["times out", "TimeoutError", "NEAR Auth sign-in timed out"],
        ["cannot be reached", "TypeError", "NEAR Auth sign-in is unreachable"],
    ])("says the token exchange %s", async (_case, name, message) => {
        stubFetch(async () => {
            throw Object.assign(new Error("fetch failed"), { name });
        });
        const tokens = authorize(config, { scope: "openid", popupBlockedPrompt: prompt });
        const url = await popupUrl();

        respond({ state: url.searchParams.get("state"), code: "the-code" });

        await expect(tokens).rejects.toThrow(new Error(message));
    });

    it("rejects a response that carries neither a code nor an error", async () => {
        const calls = mockFetch(() => json({ access_token: "access", id_token: "id" }));
        const tokens = authorize(config, { scope: "openid", popupBlockedPrompt: prompt });
        const url = await popupUrl();

        respond({ state: url.searchParams.get("state") });

        await expect(tokens).rejects.toThrow("NEAR Auth returned no authorization code");
        expect(calls).toEqual([]);
    });

    it.each([
        ["an ID token", { access_token: "access" }],
        ["an access token", { id_token: "id" }],
        ["a string access token", { access_token: 1, id_token: "id" }],
    ])("rejects a token response without %s", async (_missing, body) => {
        mockFetch(() => json(body));
        const tokens = authorize(config, { scope: "openid", popupBlockedPrompt: prompt });
        const url = await popupUrl();

        respond({ state: url.searchParams.get("state"), code: "the-code" });

        await expect(tokens).rejects.toThrow("NEAR Auth returned no tokens");
    });
});

describe("authorize with a token response whose body is JSON null", () => {
    it.each([
        [200, "NEAR Auth returned no tokens"],
        [500, "NEAR Auth token exchange failed"],
    ])("rejects a %i with a NEAR Auth error", async (status, message) => {
        const { signer: config } = await resolveFor("mainnet", "client-1");
        mockFetch(() => json(null, status));
        const tokens = authorize(config, { scope: "openid", popupBlockedPrompt: prompt });
        const url = await popupUrl();

        respond({ state: url.searchParams.get("state"), code: "the-code" });

        await expect(tokens).rejects.toThrow(new Error(message));
    });
});

describe("authorize through the sandbox broker", () => {
    it("sends the authorize and token calls to the broker, not to the tenant that issues the tokens", async () => {
        const { signer } = await resolveFor("testnet");
        const config: Signer = { ...signer, clientId: "broker-client" };
        const calls = mockFetch(() => json({ access_token: "access", id_token: "id" }));
        const tokens = authorize(config, { scope: "openid", popupBlockedPrompt: prompt, prompt: "login" });
        const url = await popupUrl();
        const { state, code_challenge: challenge, ...params } = Object.fromEntries(url.searchParams);

        respond({ state, code: "the-code" });

        await expect(tokens).resolves.toEqual({ accessToken: "access", idToken: "id" });
        expect(url.origin + url.pathname).toBe("https://sandbox.auth.near.org/authorize");
        expect(params).toEqual({
            client_id: "broker-client",
            redirect_uri: "https://dapp.example",
            response_type: "code",
            response_mode: "web_message",
            scope: "openid",
            code_challenge_method: "S256",
            prompt: "login",
        });
        const { code_verifier: verifier, ...exchange } = calls[0].body as Record<string, string>;
        expect(calls[0].url).toBe("https://sandbox.auth.near.org/oauth/token");
        expect(exchange).toEqual({
            grant_type: "authorization_code",
            client_id: "broker-client",
            redirect_uri: "https://dapp.example",
            code: "the-code",
        });
        expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    });

    it("says only that the user closed the popup, because no dapp registers a client with the broker", async () => {
        jest.useFakeTimers();
        const { signer: config } = await resolveFor("testnet");
        const rejection = expect(authorize(config, { scope: "openid", popupBlockedPrompt: prompt })).rejects.toThrow(
            new Error("User closed the NEAR Auth window"),
        );
        popup.closed = true;

        await jest.advanceTimersByTimeAsync(300);

        await rejection;
    });
});

describe("decodeJwt", () => {
    it("decodes a base64url payload", () => {
        expect(decodeJwt("header.eyJzIjoiPz8-Pz8_In0.signature")).toEqual({ s: "??>???" });
    });

    it.each([
        ["an opaque token", "opaque-token"],
        ["a payload that is not JSON", "header.bm90IGpzb24.signature"],
        ["a payload that is JSON null", "header.bnVsbA.signature"],
    ])("refuses %s", (_case, token) => {
        expect(() => decodeJwt(token)).toThrow(new Error("NEAR Auth returned a token that is not a JWT"));
    });
});
