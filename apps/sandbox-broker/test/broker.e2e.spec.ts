import type { INestApplication } from "@nestjs/common";
import { Logger } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createHash } from "crypto";
import request from "supertest";
import { runInNewContext } from "vm";
import { AppModule } from "../src/app.module";
import { BrokerService } from "../src/modules/broker/broker.service";

const DAPP = "https://my-dapp.example";
const VERIFIER = "dapp-verifier-".padEnd(43, "x");
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const TOKENS = { access_token: "access-token", id_token: "id-token", token_type: "Bearer", expires_in: 60 };

describe("sandbox broker", () => {
    let app: INestApplication;
    const fetchMock = jest.spyOn(global, "fetch");

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication({ logger: false });
        app.enableCors();
        await app.init();
    });

    afterAll(() => app.close());

    beforeEach(() => {
        fetchMock.mockReset().mockResolvedValue(new Response(JSON.stringify(TOKENS)));
    });

    /**
     * Starts a sign-in the way auth0-spa-js does.
     * @param params The authorize params to add or change.
     * @param headers The request's headers. A browser names the dApp's page, which it comes from.
     * @returns Auth0's authorize URL.
     */
    async function authorize(params: Record<string, string> = {}, headers: Record<string, string> = { Referer: `${DAPP}/` }): Promise<URL> {
        const res = await request(app.getHttpServer())
            .get("/authorize")
            .set(headers)
            .query({
                client_id: "broker-client",
                redirect_uri: `${DAPP}/callback`,
                response_type: "code",
                state: "dapp-state",
                nonce: "dapp-nonce",
                scope: "openid profile email",
                code_challenge: CHALLENGE,
                code_challenge_method: "S256",
                ...params,
            });
        expect(res.status).toBe(302);
        return new URL(res.headers.location);
    }

    /**
     * Sends the user back from Auth0.
     * @param auth0 Auth0's authorize URL, whose state names the sign-in.
     * @param params Auth0's callback params.
     * @returns The response.
     */
    function callback(auth0: URL, params: Record<string, string> = { code: "auth0-code" }) {
        return request(app.getHttpServer())
            .get("/callback")
            .query({ state: auth0.searchParams.get("state"), ...params });
    }

    /**
     * Redeems a code the way auth0-spa-js does.
     * @param code The broker's code.
     * @param verifier The PKCE verifier.
     * @param redirectUri The redirect URI the dApp started its sign-in with.
     * @returns The response.
     */
    function token(code: string, verifier = VERIFIER, redirectUri = `${DAPP}/callback`) {
        return request(app.getHttpServer()).post("/oauth/token").type("form").send({
            client_id: "broker-client",
            grant_type: "authorization_code",
            code,
            code_verifier: verifier,
            redirect_uri: redirectUri,
        });
    }

    /**
     * Loads the page a web_message answer is, the way a browser does.
     * @param html The page.
     * @param window The page's window.
     * @param window.opener The window that opened the popup, or null once the browser has cut the popup off from it.
     * @param window.parent The window that holds the iframe. A popup is its own parent.
     * @returns Whether the page still shows its text.
     */
    function load(html: string, window: { opener: { postMessage: jest.Mock } | null; parent?: { postMessage: jest.Mock } }): boolean {
        let shown = html.includes('<p id="lost">');
        const document = { getElementById: (id: string) => (id === "lost" ? { remove: () => (shown = false) } : null) };
        const self: Record<string, unknown> = { ...window };
        self.parent ??= self;
        runInNewContext(/<script>(.*)<\/script>/.exec(html)![1], { window: self, document });
        return shown;
    }

    it("should sign a dApp in by redirect", async () => {
        const auth0 = await authorize();
        expect(auth0.origin + auth0.pathname).toBe("https://login.testnet.fast-auth.com/authorize");
        expect(Object.fromEntries(auth0.searchParams)).toEqual({
            client_id: "broker-client",
            response_type: "code",
            redirect_uri: "https://sandbox.auth.near.org/callback",
            state: expect.any(String),
            code_challenge: expect.any(String),
            code_challenge_method: "S256",
            nonce: "dapp-nonce",
            scope: "openid profile email",
            prompt: "login",
        });

        const back = new URL((await callback(auth0)).headers.location);
        expect(back.origin + back.pathname).toBe(`${DAPP}/callback`);
        expect(back.searchParams.get("state")).toBe("dapp-state");
        // The broker's client has no secret: its own PKCE verifier redeems Auth0's code.
        const exchange = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
        expect(exchange).toEqual({
            grant_type: "authorization_code",
            client_id: "broker-client",
            code: "auth0-code",
            code_verifier: expect.any(String),
            redirect_uri: "https://sandbox.auth.near.org/callback",
        });
        expect(createHash("sha256").update(exchange.code_verifier).digest("base64url")).toBe(auth0.searchParams.get("code_challenge"));

        const res = await token(back.searchParams.get("code")!);
        expect(res.status).toBe(200);
        expect(res.body).toEqual(TOKENS);
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.headers["pragma"]).toBe("no-cache");
    });

    it("should pass a signing request on without forcing the login screen", async () => {
        const auth0 = await authorize({ transaction: "1,2,3", audience: "auth0.jwt.fast-auth.testnet", prompt: "consent" });

        expect(auth0.searchParams.get("transaction")).toBe("1,2,3");
        expect(auth0.searchParams.get("audience")).toBe("auth0.jwt.fast-auth.testnet");
        expect(auth0.searchParams.has("prompt")).toBe(false);
    });

    it("should tell a silent sign-in by redirect that the user has to sign in", async () => {
        const back = await authorize({ prompt: "none" });

        expect(back.origin + back.pathname).toBe(`${DAPP}/callback`);
        expect(Object.fromEntries(back.searchParams)).toEqual({
            error: "login_required",
            error_description: "Login required",
            state: "dapp-state",
        });
    });

    it("should post to a silent sign-in's iframe parent that the user has to sign in", async () => {
        const res = await request(app.getHttpServer()).get("/authorize").query({
            client_id: "broker-client",
            redirect_uri: DAPP,
            state: "dapp-state",
            code_challenge: CHALLENGE,
            response_mode: "web_message",
            prompt: "none",
        });

        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
        const parent = { postMessage: jest.fn() };
        load(res.text, { opener: null, parent });
        expect(parent.postMessage.mock.calls).toEqual([
            [
                {
                    type: "authorization_response",
                    response: { error: "login_required", error_description: "Login required", state: "dapp-state" },
                },
                "https://my-dapp.example",
            ],
        ]);
    });

    it.each([
        ["from another site", { Referer: "https://mail.example/inbox" }],
        ["from nowhere", {}],
    ])("should not send a user who comes %s to a silent sign-in's redirect URI", async (_, headers) => {
        const res = await request(app.getHttpServer()).get("/authorize").set(headers).query({
            client_id: "broker-client",
            redirect_uri: "https://evil.example/phish",
            state: "s",
            code_challenge: CHALLENGE,
            prompt: "none",
        });

        expect(res.status).toBe(400);
        expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(res.text).toContain("<p>This sign-in did not finish. Go back to the app and try again.</p>");
        expect(res.headers.location).toBeUndefined();
    });

    it("should refuse a sign-in for an unknown client", async () => {
        const res = await request(app.getHttpServer())
            .get("/authorize")
            .set("Referer", `${DAPP}/`)
            .query({ client_id: "other", redirect_uri: DAPP, state: "s", code_challenge: CHALLENGE });

        expect(res.status).toBe(400);
        expect(res.body).toEqual({ message: "Unknown client_id", error: "Bad Request", statusCode: 400 });
    });

    it("should post the code to a popup's opener, at the dApp's origin only", async () => {
        const auth0 = await authorize({ response_mode: "web_message", redirect_uri: DAPP, state: "</script>" });
        const res = await callback(auth0);

        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(res.text).toMatch(/target\.postMessage\(.+, "https:\/\/my-dapp\.example"\);/);
        expect(res.text).toContain('"state":"\\u003c/script>"');

        const opener = { postMessage: jest.fn() };
        expect(load(res.text, { opener })).toBe(false);
        expect(opener.postMessage.mock.calls).toEqual([
            [{ type: "authorization_response", response: { code: expect.any(String), state: "</script>" } }, "https://my-dapp.example"],
        ]);
    });

    it("should tell the user of a popup that has lost its opener to close it and try again", async () => {
        const auth0 = await authorize({ response_mode: "web_message", redirect_uri: DAPP });
        const res = await callback(auth0, { error: "access_denied" });

        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(res.text).toContain('<p id="lost">This window lost its link to the app. Close it and try again.</p>');
        expect(load(res.text, { opener: null })).toBe(true);
    });

    it("should pass Auth0's error on to the dApp", async () => {
        const res = await callback(await authorize(), { error: "access_denied", error_description: "User rejected" });

        expect(new URL(res.headers.location).searchParams.get("error")).toBe("access_denied");
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        ["from another site", { Referer: "https://mail.example/inbox" }],
        ["from nowhere", {}],
    ])("should not send a user whose sign-in started %s to its redirect URI with Auth0's error", async (_, headers) => {
        const auth0 = await authorize({ redirect_uri: "https://evil.example/phish" }, headers);
        const res = await callback(auth0, { error: "access_denied", error_description: "Service not found: x" });

        expect(res.status).toBe(400);
        expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(res.text).toContain("<p>This sign-in did not finish. Go back to the app and try again.</p>");
        expect(res.text).not.toContain("Service not found");
        expect(res.headers.location).toBeUndefined();
    });

    it("should not send that user there with a code Auth0 refuses either", async () => {
        const auth0 = await authorize({ redirect_uri: "https://evil.example/phish" }, {});
        fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "invalid_grant" }), { status: 403 }));
        const logged = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const res = await callback(auth0, { code: "made-up" });
        logged.mockRestore();

        expect(res.status).toBe(400);
        expect(res.text).toContain("<p>This sign-in did not finish. Go back to the app and try again.</p>");
        expect(res.headers.location).toBeUndefined();
    });

    it("should still send a user who signs in to the dApp, wherever the sign-in started", async () => {
        const res = await callback(await authorize({}, {}));

        expect(res.status).toBe(302);
        const back = new URL(res.headers.location);
        expect(back.origin + back.pathname).toBe("https://my-dapp.example/callback");
        expect((await token(back.searchParams.get("code")!)).body).toEqual(TOKENS);
    });

    it.each([
        [
            "cannot be reached",
            () => fetchMock.mockRejectedValue(new TypeError("fetch failed")),
            "Auth0 could not redeem the code: TypeError: fetch failed",
        ],
        [
            "answers with something that is not JSON",
            () => fetchMock.mockResolvedValue(new Response("<html>Bad gateway</html>")),
            `Auth0 could not redeem the code: SyntaxError: Unexpected token '<', "<html>Bad "... is not valid JSON`,
        ],
    ])("should tell the dApp when Auth0 %s", async (_, fail, log) => {
        const auth0 = await authorize({ response_mode: "web_message", redirect_uri: DAPP });
        fail();
        const logged = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const res = await callback(auth0);

        expect(logged.mock.calls).toEqual([[log]]);
        logged.mockRestore();

        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(res.text).toContain('"error":"server_error"');
        const opener = { postMessage: jest.fn() };
        load(res.text, { opener });
        expect(opener.postMessage.mock.calls).toEqual([
            [
                {
                    type: "authorization_response",
                    response: { error: "server_error", error_description: "Auth0 could not redeem the code", state: "dapp-state" },
                },
                "https://my-dapp.example",
            ],
        ]);
    });

    it("should give up on Auth0 after 10 seconds and tell the dApp", async () => {
        const auth0 = await authorize();
        const timeout = jest
            .spyOn(AbortSignal, "timeout")
            .mockReturnValue(AbortSignal.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")));
        fetchMock.mockImplementation(async (_, init) => {
            init!.signal!.throwIfAborted();
            return new Response(JSON.stringify(TOKENS));
        });
        const logged = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const res = await callback(auth0);

        expect(timeout.mock.calls).toEqual([[10_000]]);
        timeout.mockRestore();
        expect(logged.mock.calls).toEqual([["Auth0 could not redeem the code: TimeoutError: The operation was aborted due to timeout"]]);
        logged.mockRestore();
        expect(new URL(res.headers.location).searchParams.get("error_description")).toBe("Auth0 could not redeem the code");
    });

    it("should tell the dApp when Auth0 refuses the code", async () => {
        const auth0 = await authorize();
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid authorization code" }), { status: 403 }),
        );
        const logged = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const res = await callback(auth0);

        expect(logged.mock.calls).toEqual([
            ['Auth0 could not redeem the code: Error: 403 {"error":"invalid_grant","error_description":"Invalid authorization code"}'],
        ]);
        logged.mockRestore();
        expect(Object.fromEntries(new URL(res.headers.location).searchParams)).toEqual({
            error: "server_error",
            error_description: "Auth0 could not redeem the code",
            state: "dapp-state",
        });
    });

    it("should not redeem a code for a redirect URI other than the one its sign-in started with", async () => {
        const code = new URL((await callback(await authorize())).headers.location).searchParams.get("code")!;
        const res = await token(code, VERIFIER, "https://other-dapp.example/callback");

        expect(res.status).toBe(400);
        expect(res.body).toEqual({ error: "invalid_grant", error_description: "Invalid code" });
    });

    it("should redeem a code once, and only with the dApp's PKCE verifier", async () => {
        const code = new URL((await callback(await authorize())).headers.location).searchParams.get("code")!;

        expect((await token(code, "wrong-verifier".padEnd(43, "x"))).status).toBe(400);
        expect((await token(code)).status).toBe(400);
    });

    it.each([
        ["an unknown client", { client_id: "other" }],
        ["a redirect URI that is no URL", { redirect_uri: "javascript:alert(1)" }],
        ["a redirect URI that Node cannot parse", { redirect_uri: "http://xn--a.example/callback" }],
        ["a redirect URI over 2048 characters", { redirect_uri: `${DAPP}/`.padEnd(2049, "a") }],
        ["a state over 512 characters", { state: "s".repeat(513) }],
        ["a code challenge under 43 characters", { code_challenge: "c".repeat(42) }],
        ["a code challenge over 128 characters", { code_challenge: "c".repeat(129) }],
    ])("should refuse %s", async (_, params) => {
        const res = await request(app.getHttpServer())
            .get("/authorize")
            .query({ client_id: "broker-client", redirect_uri: DAPP, state: "s", code_challenge: CHALLENGE, ...params });

        expect(res.status).toBe(400);
    });

    it("should start a sign-in whose redirect URI, state and code challenge are as long as allowed", async () => {
        const auth0 = await authorize({
            redirect_uri: `${DAPP}/`.padEnd(2048, "a"),
            state: "s".repeat(512),
            code_challenge: "c".repeat(128),
        });

        expect(auth0.origin + auth0.pathname).toBe("https://login.testnet.fast-auth.com/authorize");
    });

    it("should tell the user of a sign-in it does not know to close the window and try again", async () => {
        const res = await request(app.getHttpServer()).get("/callback").query({ state: "<script>alert(1)</script>", code: "c" });

        expect(res.status).toBe(400);
        expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(res.text).toContain("<p>This sign-in has expired. Close this window and try again.</p>");
        expect(res.text).not.toContain("alert");
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        ["no state", {}],
        ["an error and no state", { error: "access_denied" }],
        ["two states", { state: ["a", "b"] }],
        ["two codes", { state: "s", code: ["a", "b"] }],
    ])("should show that page to a callback with %s", async (_, params) => {
        const res = await request(app.getHttpServer()).get("/callback").query(params);

        expect(res.status).toBe(400);
        expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(res.text).toContain("<p>This sign-in has expired. Close this window and try again.</p>");
    });

    it("should still answer a token request it cannot read in JSON", async () => {
        const res = await request(app.getHttpServer()).post("/oauth/token").send({});

        expect(res.status).toBe(400);
        expect(res.body).toEqual({
            message: ["code must be a string", "code_verifier must be a string", "redirect_uri must be a string"],
            error: "Bad Request",
            statusCode: 400,
        });
    });

    it("should show that page to a callback that comes a second time", async () => {
        const auth0 = await authorize({ response_mode: "web_message", redirect_uri: DAPP });
        expect((await callback(auth0)).status).toBe(200);

        const again = await callback(auth0);
        expect(again.status).toBe(400);
        expect(again.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(again.text).toContain("This sign-in has expired. Close this window and try again.");
        expect(again.text).not.toContain("postMessage");
    });

    it("should let any page call the token endpoint", async () => {
        const res = await request(app.getHttpServer())
            .options("/oauth/token")
            .set("Origin", DAPP)
            .set("Access-Control-Request-Method", "POST")
            .set("Access-Control-Request-Headers", "content-type,auth0-client");

        expect(res.headers["access-control-allow-origin"]).toBe("*");
        expect(res.headers["access-control-allow-headers"]).toBe("content-type,auth0-client");
    });

    it("should send the user back to the dApp they sign out of", async () => {
        const res = await request(app.getHttpServer())
            .get("/v2/logout")
            .set("Referer", `${DAPP}/`)
            .query({ client_id: "broker-client", returnTo: `${DAPP}/signed-out` });

        expect(res.status).toBe(302);
        expect(res.headers.location).toBe("https://my-dapp.example/signed-out");
    });

    it.each([
        ["from another site", "https://evil.example", { Referer: "https://mail.example/inbox" }],
        ["from a page that is no URL", "https://evil.example", { Referer: "about:blank" }],
        ["from nowhere", "https://evil.example", {}],
        // Chrome navigates to this URL, which Node cannot parse.
        ["from that site's own page", "http://xn--a.evil.com/phish", { Referer: "http://xn--a.evil.com/" }],
        ["from nowhere", "http://xn--a.evil.com/phish", {}],
    ])("should not send a user who comes %s to the site %s", async (_, returnTo, headers) => {
        const res = await request(app.getHttpServer()).get("/v2/logout").set(headers).query({ client_id: "broker-client", returnTo });

        expect(res.status).toBe(200);
        expect(res.text).toBe("You are signed out.");
        expect(res.headers.location).toBeUndefined();
    });

    it.each([
        ["/livez", { status: "ok" }],
        ["/readyz", { status: "ok", checks: {} }],
    ])("should answer the %s probe", async (path, body) => {
        const res = await request(app.getHttpServer()).get(path);

        expect(res.status).toBe(200);
        expect(res.body).toEqual(body);
    });
});

describe("sandbox broker's expiry timers", () => {
    let broker: BrokerService;
    const fetchMock = jest.spyOn(global, "fetch");

    /**
     * Starts a sign-in.
     * @returns The state that names it.
     */
    const authorize = () =>
        new URL(
            broker.authorizeUrl(
                {
                    client_id: "broker-client",
                    redirect_uri: `${DAPP}/callback`,
                    state: "dapp-state",
                    code_challenge: CHALLENGE,
                },
                true,
            ),
        ).searchParams.get("state")!;

    beforeEach(async () => {
        jest.useFakeTimers();
        fetchMock.mockReset().mockResolvedValue(new Response(JSON.stringify(TOKENS)));
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        broker = moduleRef.get(BrokerService);
    });

    afterEach(() => jest.useRealTimers());

    it("should leave no timer behind a sign-in that ends in an error", async () => {
        const state = authorize();
        expect(jest.getTimerCount()).toBe(1);

        await broker.finish({ state, error: "access_denied" });
        expect(jest.getTimerCount()).toBe(0);
    });

    it("should leave no timer behind a sign-in whose code is redeemed", async () => {
        const { params } = (await broker.finish({ state: authorize(), code: "auth0-code" }))!;
        expect(jest.getTimerCount()).toBe(1);

        broker.redeem({ code: params.code, code_verifier: VERIFIER, redirect_uri: `${DAPP}/callback` });
        expect(jest.getTimerCount()).toBe(0);
    });

    it("should still expire a sign-in nobody ends after 10 minutes", async () => {
        const state = authorize();

        jest.advanceTimersByTime(10 * 60 * 1000 - 1);
        expect(jest.getTimerCount()).toBe(1);
        jest.advanceTimersByTime(1);
        expect(jest.getTimerCount()).toBe(0);
        await expect(broker.finish({ state, error: "access_denied" })).rejects.toThrow("This sign-in has expired.");
    });
});
