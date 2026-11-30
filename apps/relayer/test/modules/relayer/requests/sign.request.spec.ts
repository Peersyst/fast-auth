import { createServer, RequestListener, Server } from "node:http";
import { AddressInfo } from "node:net";
import { SignJWT, createLocalJWKSet, createRemoteJWKSet, exportJWK, generateKeyPair, JWK, KeyLike } from "jose";
import { issuerJwksUrl, SignRequest, validate } from "../../../../src/modules/relayer/requests/sign.request";
import { RelayerErrorBody, RelayerErrorCodes } from "../../../../src/modules/relayer/error/relayer-error-codes";

const ISSUER = "https://tenant.test/";
const GUARD_ID = "jwt#https://tenant.test/";

describe("validate", () => {
    let key: KeyLike;
    let otherKey: KeyLike;
    let jwks: ReturnType<typeof createLocalJWKSet>;

    beforeAll(async () => {
        const pair = await generateKeyPair("RS256");
        key = pair.privateKey;
        otherKey = (await generateKeyPair("RS256")).privateKey;
        jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] });
    });

    // `expiresIn: null` leaves the token without `exp`.
    const token = (claims: object, options: { signWith?: KeyLike; issuer?: string; expiresIn?: string | null } = {}) => {
        const jwt = new SignJWT({ fatxn: [1], ...claims })
            .setProtectedHeader({ alg: "RS256", kid: "k1" })
            .setIssuer(options.issuer ?? ISSUER);
        if (options.expiresIn !== null) jwt.setExpirationTime(options.expiresIn ?? "5m");
        return jwt.sign(options.signWith ?? key);
    };

    const request = (verifyPayload: string): SignRequest => ({
        guard_id: GUARD_ID,
        algorithm: "eddsa",
        sign_payload: [1],
        verify_payload: verifyPayload,
    });

    // The error body `validate` rejects with, or undefined when it accepts.
    const errorOf = (verifyPayload: string) =>
        validate(request(verifyPayload), GUARD_ID, ISSUER, jwks).then(
            () => undefined,
            (e) => e.getResponse(),
        );

    const invalidPayload = RelayerErrorBody[RelayerErrorCodes.INVALID_VERIFY_PAYLOAD];

    it("accepts a token the issuer signed", async () => {
        expect(await errorOf(await token({}))).toBeUndefined();
    });

    it("rejects a token signed by an unknown key", async () => {
        expect(await errorOf(await token({}, { signWith: otherKey }))).toEqual(invalidPayload);
    });

    it("rejects an expired token", async () => {
        expect(await errorOf(await token({}, { expiresIn: "-1m" }))).toEqual(invalidPayload);
    });

    it("rejects a token without an expiry", async () => {
        expect(await errorOf(await token({}, { expiresIn: null }))).toEqual(invalidPayload);
    });

    it("accepts a token that expired a moment ago, within the clock tolerance", async () => {
        expect(await errorOf(await token({}, { expiresIn: "-2s" }))).toBeUndefined();
    });

    it.each<[string, unknown, number[]]>([
        ["is shorter than sign_payload", [1, 2], [1, 2, 3]],
        ["is longer than sign_payload", [1, 2, 3, 4], [1, 2, 3]],
        ["differs from sign_payload in one byte", [1, 2, 4], [1, 2, 3]],
        ["is not an array", "1,2,3", [1, 2, 3]],
        ["is missing", undefined, [1, 2, 3]],
    ])("rejects a token whose fatxn %s", async (_, fatxn, signPayload) => {
        const result = validate({ ...request(await token({ fatxn })), sign_payload: signPayload }, GUARD_ID, ISSUER, jwks);
        await expect(result).rejects.toMatchObject({ response: RelayerErrorBody[RelayerErrorCodes.TRANSACTION_PAYLOAD_MISMATCH] });
    });

    it("accepts a token whose fatxn is exactly sign_payload", async () => {
        const result = validate({ ...request(await token({ fatxn: [7, 0, 255] })), sign_payload: [7, 0, 255] }, GUARD_ID, ISSUER, jwks);
        await expect(result).resolves.toBeUndefined();
    });

    it("rejects a token from another issuer", async () => {
        expect(await errorOf(await token({}, { issuer: "https://other.test/" }))).toEqual(invalidPayload);
    });

    it("rejects an unsigned token", async () => {
        const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
        const unsigned = `${encode({ alg: "none" })}.${encode({ iss: ISSUER, exp: 9999999999 })}.`;
        expect(await errorOf(unsigned)).toEqual(invalidPayload);
    });
});

describe("validate against the issuer's published key set", () => {
    let key: KeyLike;
    let publicJwk: JWK;
    let server: Server | undefined;

    beforeAll(async () => {
        const pair = await generateKeyPair("RS256");
        key = pair.privateKey;
        publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
    });

    afterEach(() => {
        server?.closeAllConnections();
        server?.close();
        server = undefined;
    });

    // Starts an issuer that answers its key set requests with `handler`, and returns the issuer URL.
    const serveIssuer = async (handler: RequestListener): Promise<string> => {
        server = createServer(handler);
        await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    };

    const errorOf = async (issuer: string, kid = "k1") => {
        const verifyPayload = await new SignJWT({ fatxn: [1] })
            .setProtectedHeader({ alg: "RS256", kid })
            .setIssuer(issuer)
            .setExpirationTime("5m")
            .sign(key);
        const jwks = createRemoteJWKSet(issuerJwksUrl(issuer), { timeoutDuration: 200 });
        return validate(
            { guard_id: GUARD_ID, algorithm: "eddsa", sign_payload: [1], verify_payload: verifyPayload },
            GUARD_ID,
            issuer,
            jwks,
        ).then(
            () => undefined,
            (e) => e.getResponse(),
        );
    };

    const serveKeySet: RequestListener = (req, res) => {
        res.writeHead(req.url === "/.well-known/jwks.json" ? 200 : 404, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [publicJwk] }));
    };

    it("accepts a token signed by a key the issuer publishes", async () => {
        expect(await errorOf(await serveIssuer(serveKeySet))).toBeUndefined();
    });

    it("rejects a token signed by a key the issuer does not publish", async () => {
        expect(await errorOf(await serveIssuer(serveKeySet), "unknown")).toEqual(
            RelayerErrorBody[RelayerErrorCodes.INVALID_VERIFY_PAYLOAD],
        );
    });

    it("rejects a token when the issuer's key set cannot be fetched", async () => {
        expect(await errorOf(await serveIssuer((_, res) => res.writeHead(500).end()))).toEqual(
            RelayerErrorBody[RelayerErrorCodes.INVALID_VERIFY_PAYLOAD],
        );
    });
});

describe("issuerJwksUrl", () => {
    it.each([
        ["https://tenant.test/", "https://tenant.test/.well-known/jwks.json"],
        ["https://tenant.test", "https://tenant.test/.well-known/jwks.json"],
        ["https://host.test/tenants/a/", "https://host.test/tenants/a/.well-known/jwks.json"],
        ["https://host.test/tenants/a", "https://host.test/tenants/a/.well-known/jwks.json"],
    ])("keeps the path of %s", (issuer, expected) => {
        expect(issuerJwksUrl(issuer).href).toBe(expected);
    });
});
