import { KeyPair } from "@near-js/crypto";
import { sha256 } from "@noble/hashes/sha2";

import { dappSetsClientId, json, stubFetch } from "../mocks";

type Wallet = {
    signIn: (params: object) => Promise<unknown>;
    signAndSendTransaction: (params: object) => Promise<unknown>;
};
type Listener = (event: { data: unknown }) => void;

const keyPair = KeyPair.fromString("ed25519:dZ8rnytHWMHtDhV9Fb5W72a9iUgoqYNEbws3G5yAZMGb5zF6ogWqLNpNqfqbhmyx8DrLb4vgEADuHqa4HrJuMu9");
const publicKey = "ed25519:AFmgVeDifHHE25EuYSQQMu1d6ymL3TpV9zhUiJtoeesZ";
const implicitAccountId = "8981d5a51acda8cfb94b5c39a29a728060700617651de603558400bad67e28f0";
const sub = "google-oauth2|1";
const broadcastOutcome = { status: { SuccessValue: "" }, transaction_outcome: { id: "BroadcastTx" }, receipts_outcome: [] };
const transfer = { type: "Transfer", params: { deposit: "1" } };

const listeners = new Set<Listener>();
const store = new Map<string, string>();
let opened: URL[];
let requests: string[];
let relayedPayload: number[];
let wallet: Wallet;

/**
 * Encodes claims as an unsigned JWT.
 * @param claims The token's claims.
 * @returns The token.
 */
const jwt = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64")}.x`;

/**
 * Builds the result of a transaction that carries the MPC signature of the relayed payload.
 * @returns The transaction's outcome.
 */
const signedOutcome = () => {
    const signature = Array.from(keyPair.sign(sha256(Uint8Array.from(relayedPayload))).signature);
    const value = Buffer.from(JSON.stringify({ scheme: "Ed25519", signature })).toString("base64");
    return { status: { SuccessValue: value }, receipts_outcome: [] };
};

/**
 * Answers every request the wallet makes as Auth0, the relayers, the indexer and the NEAR nodes would, and records it.
 * @param url The request's URL.
 * @param init The request's options.
 * @returns The response.
 */
const respond = (url: string, init?: { body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;

    if (url.endsWith("/oauth/token")) {
        requests.push(url);
        const transaction = opened.at(-1)!.searchParams.get("transaction");
        const accessClaims = transaction ? { sub, fatxn: transaction.split(",").map(Number) } : { sub };
        return json({ access_token: jwt(accessClaims), id_token: jwt({ sub }) });
    }
    if (url.includes("/public_key/")) {
        requests.push(url);
        return json({ account_ids: [] });
    }
    if (url.endsWith("/relayer/fast-auth/sign-tx")) {
        requests.push(url);
        relayedPayload = body.sign_payload;
        return json({ result: signedOutcome() });
    }

    const { method, params } = body;
    const rpc = (result: unknown) => json({ jsonrpc: "2.0", id: 0, result });
    if (method === "query" && params.request_type === "call_function") {
        const args = JSON.parse(Buffer.from(params.args_base64, "base64").toString());
        requests.push(`${url} ${params.method_name} on ${params.account_id} for ${args.predecessor} at ${args.path}`);
        return rpc({ result: Array.from(Buffer.from(JSON.stringify(publicKey))), logs: [] });
    }
    requests.push(`${url} ${method}${method === "query" ? ` ${params.request_type} of ${params.account_id}` : ""}`);
    if (method === "query") return rpc({ nonce: 5, permission: "FullAccess", block_height: 1, block_hash: "h" });
    if (method === "block") return rpc({ header: { hash: "11111111111111111111111111111111" } });
    return rpc(broadcastOutcome);
};

/**
 * Describes the Auth0 window the wallet opened.
 * @returns Its origin and path, client and audience.
 */
const authorizeWindow = () =>
    opened.map((url) => ({
        at: url.origin + url.pathname,
        clientId: url.searchParams.get("client_id"),
        audience: url.searchParams.get("audience"),
    }));

beforeAll(() => {
    Object.assign(window, {
        addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
        removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
    });
    Object.assign(window.selector, {
        outerWidth: 1000,
        outerHeight: 800,
        screenX: 0,
        screenY: 0,
        ui: { whenApprove: async () => {} },
        open: (url: string) => {
            const authorizeUrl = new URL(url);
            opened.push(authorizeUrl);
            const state = authorizeUrl.searchParams.get("state");
            setImmediate(() =>
                listeners.forEach((listener) => listener({ data: { type: "authorization_response", response: { state, code: "code" } } })),
            );
            return { closed: false, windowIdPromise: Promise.resolve("w1"), close: () => {} };
        },
        storage: {
            get: async (key: string) => store.get(key) ?? null,
            set: async (key: string, value: string) => void store.set(key, value),
        },
        ready: (registered: Wallet) => (wallet = registered),
    });
    jest.isolateModules(() => require("../../src/index"));
});

beforeEach(() => {
    store.clear();
    listeners.clear();
    opened = [];
    requests = [];
    stubFetch(async (url, init) => respond(url, init));
});

describe("a mainnet dapp that sets its client ID", () => {
    beforeEach(() => dappSetsClientId("dapp-client"));

    it("signs in on the production tenant with the dapp's client and finds the account on mainnet", async () => {
        await expect(wallet.signIn({ network: "mainnet" })).resolves.toEqual([{ accountId: implicitAccountId, publicKey }]);

        expect(authorizeWindow()).toEqual([{ at: "https://login.auth.near.org/authorize", clientId: "dapp-client", audience: null }]);
        expect(requests).toEqual([
            "https://login.auth.near.org/oauth/token",
            "https://free.rpc.fastnear.com derived_public_key on v1.signer for fast-auth.near at jwt#https://login.auth.near.org/#google-oauth2|1",
            `https://api.fastnear.com/v0/public_key/${encodeURIComponent(publicKey)}`,
        ]);
        expect(JSON.parse(store.get("session:mainnet")!)).toEqual({
            auth0Domain: "login.auth.near.org",
            sub,
            accountId: implicitAccountId,
            publicKey,
        });
    });

    it("signs with the production audience and relayer and sends the transaction on mainnet", async () => {
        store.set("session:mainnet", JSON.stringify({ auth0Domain: "login.auth.near.org", sub, accountId: "alice.near", publicKey }));

        await expect(wallet.signAndSendTransaction({ network: "mainnet", receiverId: "bob.near", actions: [transfer] })).resolves.toEqual(
            broadcastOutcome,
        );

        expect(authorizeWindow()).toEqual([
            { at: "https://login.auth.near.org/authorize", clientId: "dapp-client", audience: "auth0.jwt.fast-auth.near" },
        ]);
        expect(requests).toEqual([
            "https://free.rpc.fastnear.com block",
            "https://free.rpc.fastnear.com query view_access_key of alice.near",
            "https://login.auth.near.org/oauth/token",
            "https://fast-auth-production.aws.peersyst.tech/api/relayer/fast-auth/sign-tx",
            "https://free.rpc.fastnear.com send_tx",
        ]);
    });
});

describe("a testnet dapp that sets its client ID", () => {
    beforeEach(() => dappSetsClientId("dapp-client"));

    it("signs in on the production tenant and mainnet MPC, and finds the account on testnet", async () => {
        await expect(wallet.signIn({ network: "testnet" })).resolves.toEqual([{ accountId: implicitAccountId, publicKey }]);

        expect(authorizeWindow()).toEqual([{ at: "https://login.auth.near.org/authorize", clientId: "dapp-client", audience: null }]);
        expect(requests).toEqual([
            "https://login.auth.near.org/oauth/token",
            "https://free.rpc.fastnear.com derived_public_key on v1.signer for fast-auth.near at jwt#https://login.auth.near.org/#google-oauth2|1",
            `https://test.api.fastnear.com/v0/public_key/${encodeURIComponent(publicKey)}`,
        ]);
        expect(JSON.parse(store.get("session:testnet")!)).toEqual({
            auth0Domain: "login.auth.near.org",
            sub,
            accountId: implicitAccountId,
            publicKey,
        });
    });

    it("builds and sends the transaction on testnet and has it signed on mainnet through the production relayer", async () => {
        store.set("session:testnet", JSON.stringify({ auth0Domain: "login.auth.near.org", sub, accountId: "alice.testnet", publicKey }));

        await expect(
            wallet.signAndSendTransaction({ network: "testnet", receiverId: "bob.testnet", actions: [transfer] }),
        ).resolves.toEqual(broadcastOutcome);

        expect(authorizeWindow()).toEqual([
            { at: "https://login.auth.near.org/authorize", clientId: "dapp-client", audience: "auth0.jwt.fast-auth.near" },
        ]);
        expect(requests).toEqual([
            "https://test.rpc.fastnear.com block",
            "https://test.rpc.fastnear.com query view_access_key of alice.testnet",
            "https://login.auth.near.org/oauth/token",
            "https://fast-auth-production.aws.peersyst.tech/api/relayer/fast-auth/sign-tx",
            "https://test.rpc.fastnear.com send_tx",
        ]);
    });
});

describe("a testnet dapp that sets no client ID", () => {
    beforeEach(() => dappSetsClientId(undefined));

    it("signs in through the sandbox broker with the shared client and finds the account on testnet", async () => {
        await expect(wallet.signIn({ network: "testnet" })).resolves.toEqual([{ accountId: implicitAccountId, publicKey }]);

        expect(authorizeWindow()).toEqual([
            { at: "https://sandbox.auth.near.org/authorize", clientId: "np8paqIpMWmNbzT4xAvOOapZBjsOpptl", audience: null },
        ]);
        expect(requests).toEqual([
            "https://sandbox.auth.near.org/oauth/token",
            "https://test.rpc.fastnear.com derived_public_key on v1.signer-prod.testnet for fast-auth.testnet at jwt#https://login.testnet.fast-auth.com/#google-oauth2|1",
            `https://test.api.fastnear.com/v0/public_key/${encodeURIComponent(publicKey)}`,
        ]);
        expect(JSON.parse(store.get("session:testnet")!)).toEqual({
            auth0Domain: "login.testnet.fast-auth.com",
            sub,
            accountId: implicitAccountId,
            publicKey,
        });
    });

    it("signs with the sandbox audience and the staging relayer and sends the transaction on testnet", async () => {
        store.set(
            "session:testnet",
            JSON.stringify({ auth0Domain: "login.testnet.fast-auth.com", sub, accountId: "alice.testnet", publicKey }),
        );

        await expect(
            wallet.signAndSendTransaction({ network: "testnet", receiverId: "bob.testnet", actions: [transfer] }),
        ).resolves.toEqual(broadcastOutcome);

        expect(authorizeWindow()).toEqual([
            {
                at: "https://sandbox.auth.near.org/authorize",
                clientId: "np8paqIpMWmNbzT4xAvOOapZBjsOpptl",
                audience: "auth0.jwt.fast-auth.testnet",
            },
        ]);
        expect(requests).toEqual([
            "https://test.rpc.fastnear.com block",
            "https://test.rpc.fastnear.com query view_access_key of alice.testnet",
            "https://sandbox.auth.near.org/oauth/token",
            "https://fast-auth-staging.aws.peersyst.tech/api/relayer/fast-auth/sign-tx",
            "https://test.rpc.fastnear.com send_tx",
        ]);
    });
});

describe("a mainnet dapp that sets no client ID", () => {
    beforeEach(() => dappSetsClientId(undefined));

    it("refuses to sign in or sign before opening a window or calling the network", async () => {
        store.set("session:mainnet", JSON.stringify({ auth0Domain: "login.auth.near.org", sub, accountId: "alice.near", publicKey }));
        const noClient = new Error("NEAR Auth needs the dapp to set window.nearAuth.clientId to its Auth0 client ID");

        await expect(wallet.signIn({ network: "mainnet" })).rejects.toThrow(noClient);
        await expect(wallet.signAndSendTransaction({ network: "mainnet", receiverId: "bob.near", actions: [transfer] })).rejects.toThrow(
            noClient,
        );

        expect(opened).toEqual([]);
        expect(requests).toEqual([]);
    });
});
