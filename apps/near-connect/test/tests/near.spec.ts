import { KeyType, PublicKey } from "@near-js/crypto";
import { actionCreators, createTransaction, Signature, SignedTransaction } from "@near-js/transactions";

import type { WalletConfig } from "../../src/config";
import { broadcast, buildDelegateAction, buildTransaction, derivePublicKey, findAccountIds } from "../../src/near";
import { json, mockBroadcast, mockFetch, mockUrlFetch, resolveFor } from "../mocks";

const DERIVED_KEY = "ed25519:22skMptHjFWNyuEWY22ftn2AbLPSYpmYwGJRGwpNHbTV";
const IMPLICIT = "0f56a5f028dfc089ec7c39c1183b321b4d8f89ba5bec9e1762803cc2491f6ef8";
// nearcore's test_serialize_transaction vector, whose hash is 4GXvjMFN6wSxnU9jEVT8HbXP5Yk6yELX9faRSKp6n9fX.
const key = PublicKey.from("22skMptHjFWNyuEWY22ftn2AbLPSYpmYwGJRGwpNHbTV");
const transaction = createTransaction(
    "test.near",
    key,
    "123",
    1,
    [
        actionCreators.createAccount(),
        actionCreators.deployContract(Uint8Array.of(1, 2, 3)),
        actionCreators.functionCall("qqq", Uint8Array.of(1, 2, 3), 1000n, 1000000n),
        actionCreators.transfer(123n),
        actionCreators.stake(1000000n, key),
        actionCreators.addKey(key, actionCreators.functionCallAccessKey("zzz", ["www"], undefined)),
        actionCreators.deleteKey(key),
        actionCreators.deleteAccount("123"),
    ],
    new Uint8Array(32),
);
const signed = new SignedTransaction({ transaction, signature: new Signature({ keyType: KeyType.ED25519, data: new Uint8Array(64) }) });
const signedBase64 = Buffer.from(signed.encode()).toString("base64");

let testnet: WalletConfig;
let mainnet: WalletConfig;

beforeAll(async () => {
    testnet = await resolveFor("testnet");
    mainnet = await resolveFor("mainnet", "client-1");
});

afterEach(() => jest.useRealTimers());

describe("derivePublicKey", () => {
    it.each([
        ["testnet", "v1.signer-prod.testnet", "fast-auth.testnet"],
        ["mainnet", "v1.signer", "fast-auth.near"],
    ])("asks the %s MPC contract for the Ed25519 key of the user's path under the FastAuth contract", async (network, mpc, fastAuth) => {
        const derived = { result: Array.from(Buffer.from(JSON.stringify(DERIVED_KEY))), logs: [] };
        const calls = mockFetch(() => json({ jsonrpc: "2.0", id: 0, result: derived }));

        await expect(
            derivePublicKey((network === "testnet" ? testnet : mainnet).signer, "jwt#https://issuer.example/#user-1"),
        ).resolves.toBe(DERIVED_KEY);

        const { account_id: contractId, method_name: methodName, args_base64: args } = calls[0].body.params as Record<string, string>;
        expect({ contractId, methodName }).toEqual({ contractId: mpc, methodName: "derived_public_key" });
        expect(JSON.parse(Buffer.from(args, "base64").toString())).toEqual({
            path: "jwt#https://issuer.example/#user-1",
            predecessor: fastAuth,
            domain_id: 1,
        });
    });
});

describe("the RPC it trusts", () => {
    it("derives the key through its own RPC, not the providers the dapp passes", async () => {
        expect(window.selector.providers.testnet).toEqual(["https://a.rpc"]);
        const derived = { result: Array.from(Buffer.from(JSON.stringify(DERIVED_KEY))), logs: [] };
        const derivations = mockFetch(() => json({ jsonrpc: "2.0", id: 0, result: derived }));

        await derivePublicKey(testnet.signer, "jwt#https://issuer.example/#user-1");

        expect(derivations.map(({ url }) => url)).toEqual(["https://test.rpc.fastnear.com"]);
    });
});

describe("findAccountIds", () => {
    it("lists every account the indexer associates with the key", async () => {
        const urls = mockUrlFetch(() => json({ account_ids: ["alice.testnet", "shared.testnet"] }));

        await expect(findAccountIds(testnet.chain, DERIVED_KEY)).resolves.toEqual(["alice.testnet", "shared.testnet"]);
        expect(urls).toEqual([`https://test.api.fastnear.com/v0/public_key/${encodeURIComponent(DERIVED_KEY)}`]);
    });

    it("fails sign-in when the indexer cannot be reached", async () => {
        jest.useFakeTimers();
        mockUrlFetch(() => json({}));
        const rejection = expect(findAccountIds(testnet.chain, DERIVED_KEY)).rejects.toThrow(
            "NEAR Auth could not reach the account indexer. Try again in a moment.",
        );

        await jest.runAllTimersAsync();

        await rejection;
    });
});

describe("broadcast", () => {
    it("returns the outcome the node reports", async () => {
        const outcome = { status: { SuccessValue: "" }, transaction_outcome: { id: "4GXvjMFN6wSxnU9jEVT8HbXP5Yk6yELX9faRSKp6n9fX" } };
        const bodies = mockBroadcast(json({ jsonrpc: "2.0", id: 0, result: outcome }));

        await expect(broadcast(testnet.chain, signed)).resolves.toEqual(outcome);
        expect(bodies).toEqual([
            expect.objectContaining({ method: "send_tx", params: { signed_tx_base64: signedBase64, wait_until: "EXECUTED_OPTIMISTIC" } }),
        ]);
    });

    it("names the transaction when no provider confirms it", async () => {
        jest.useFakeTimers();
        const bodies = mockBroadcast(
            json({ jsonrpc: "2.0", id: 0, error: { name: "HANDLER_ERROR", cause: { name: "TIMEOUT_ERROR" } } }, 408),
        );
        const rejection = expect(broadcast(testnet.chain, signed)).rejects.toThrow(
            "NEAR Auth could not confirm transaction 4GXvjMFN6wSxnU9jEVT8HbXP5Yk6yELX9faRSKp6n9fX. " +
                "It can still execute for about 14 hours, so check its status before sending it again.",
        );

        await jest.runAllTimersAsync();

        await rejection;
        expect(bodies.map((body) => body.params.signed_tx_base64)).toEqual(Array(6).fill(signedBase64));
    });

    it("says another transaction took the nonce when the node rejects it", async () => {
        const bodies = mockBroadcast(
            json({
                jsonrpc: "2.0",
                id: 0,
                error: {
                    name: "HANDLER_ERROR",
                    cause: { name: "INVALID_TRANSACTION" },
                    code: -32000,
                    message: "Server error",
                    data: { TxExecutionError: { InvalidTxError: { InvalidNonce: { tx_nonce: 1, ak_nonce: 5 } } } },
                },
            }),
        );

        await expect(broadcast(testnet.chain, signed)).rejects.toThrow(
            "NEAR Auth could not send this transaction because the account's nonce moved first. Try again.",
        );
        expect(bodies).toHaveLength(1);
    });

    it("passes a rejected request through", async () => {
        const bodies = mockBroadcast(json({ jsonrpc: "2.0", error: { name: "REQUEST_VALIDATION_ERROR" } }, 400));

        await expect(broadcast(testnet.chain, signed)).rejects.toThrow("400 RPC Error");
        expect(bodies).toHaveLength(1);
    });
});

describe("buildTransaction", () => {
    const request = {
        signerId: "alice.testnet",
        publicKey: DERIVED_KEY,
        receiverId: "bob.testnet",
        actions: [actionCreators.transfer(1n)],
    };

    /**
     * Stubs a node whose latest block has an all-zero hash and whose access key is at nonce 41.
     * @returns The recorded requests, updated as they arrive.
     */
    const mockNode = () =>
        mockFetch(({ body }) =>
            json({
                jsonrpc: "2.0",
                id: 0,
                result:
                    body.method === "block"
                        ? { header: { hash: "11111111111111111111111111111111" } }
                        : { nonce: 41, permission: "FullAccess" },
            }),
        );

    it("numbers the transaction one past the access key's nonce, read at optimistic finality", async () => {
        const calls = mockNode();

        const built = await buildTransaction(testnet.chain, request);

        expect(built.nonce).toBe(42n);
        expect(built.signerId).toBe("alice.testnet");
        expect(built.receiverId).toBe("bob.testnet");
        expect(built.blockHash).toEqual(new Uint8Array(32));
        expect(calls.map((call) => call.body.params)).toEqual([
            { finality: "final" },
            { request_type: "view_access_key", finality: "optimistic", account_id: "alice.testnet", public_key: DERIVED_KEY },
        ]);
    });

    it("keeps the nonce a batch assigns without reading the access key", async () => {
        const calls = mockNode();

        const built = await buildTransaction(testnet.chain, { ...request, nonce: 7n });

        expect(built.nonce).toBe(7n);
        expect(calls.map((call) => call.body.method)).toEqual(["block"]);
    });

    it("refuses a transaction over 1,024 bytes", async () => {
        mockNode();
        const actions = [actionCreators.functionCall("m", new Uint8Array(1100), 1n, 0n)];

        await expect(buildTransaction(testnet.chain, { ...request, actions })).rejects.toThrow(
            "NEAR Auth can sign up to 1024 bytes. This one is 1243.",
        );
    });

    describe("when the access key cannot be read", () => {
        const missingKey = { block_hash: "7rZjPwsgVnuw9Nm6kdhfC7hfiW96vCs7zDgaQS61eNkk", block_height: 278519378, logs: [] };

        /**
         * Stubs a node that reports a missing account's key as a missing key, as mainnet nodes do.
         * @param accountExists Whether the signer's account exists.
         * @returns The recorded requests, updated as they arrive.
         */
        const mockNodeWithoutKey = (accountExists: boolean) =>
            mockFetch(({ body }) => {
                const params = body.params as { request_type?: string; account_id?: string; public_key?: string };
                if (body.method === "block")
                    return json({ jsonrpc: "2.0", id: 0, result: { header: { hash: "11111111111111111111111111111111" } } });
                if (params.request_type === "view_access_key") {
                    const error = `access key ${params.public_key} does not exist while viewing`;
                    return json({ jsonrpc: "2.0", id: 0, result: { ...missingKey, error } });
                }
                if (accountExists)
                    return json({
                        jsonrpc: "2.0",
                        id: 0,
                        result: { amount: "0", locked: "0", code_hash: "11111111111111111111111111111111" },
                    });
                return json({
                    jsonrpc: "2.0",
                    id: 0,
                    error: {
                        name: "HANDLER_ERROR",
                        cause: { info: { requested_account_id: params.account_id }, name: "UNKNOWN_ACCOUNT" },
                        code: -32000,
                        message: "Server error",
                        data: `account ${params.account_id} does not exist while viewing`,
                    },
                });
            });

        it("tells a new user to fund the implicit account that does not exist yet", async () => {
            const calls = mockNodeWithoutKey(false);

            await expect(buildTransaction(testnet.chain, { ...request, signerId: IMPLICIT })).rejects.toThrow(
                new Error(`NEAR Auth account ${IMPLICIT} has no NEAR on testnet yet. Send testnet NEAR to it, then try again.`),
            );
            expect(calls.map((call) => call.body.params)).toEqual([
                { finality: "final" },
                { request_type: "view_access_key", finality: "optimistic", account_id: IMPLICIT, public_key: DERIVED_KEY },
                { request_type: "view_account", finality: "optimistic", account_id: IMPLICIT },
            ]);
            expect(new Set(calls.map((call) => call.url))).toEqual(new Set([testnet.chain.rpcUrls[0]]));
        });

        it("passes the node's error through when the implicit account exists without the key", async () => {
            mockNodeWithoutKey(true);

            await expect(buildTransaction(testnet.chain, { ...request, signerId: IMPLICIT })).rejects.toThrow(
                `Querying failed: access key ${DERIVED_KEY} does not exist while viewing.`,
            );
        });

        it("passes the node's error through for a named account, without asking whether it exists", async () => {
            const calls = mockNodeWithoutKey(false);

            await expect(buildTransaction(testnet.chain, request)).rejects.toThrow(
                `Querying failed: access key ${DERIVED_KEY} does not exist while viewing.`,
            );
            expect(calls.map((call) => call.body.params)).toEqual([
                { finality: "final" },
                { request_type: "view_access_key", finality: "optimistic", account_id: "alice.testnet", public_key: DERIVED_KEY },
            ]);
        });

        it("tells a new user to fund the implicit account when the node answers UNKNOWN_ACCOUNT, as testnet nodes do", async () => {
            const calls = mockFetch(({ body }) =>
                body.method === "block"
                    ? json({ jsonrpc: "2.0", id: 0, result: { header: { hash: "11111111111111111111111111111111" } } })
                    : json({
                          jsonrpc: "2.0",
                          id: 0,
                          error: {
                              name: "HANDLER_ERROR",
                              cause: { info: { requested_account_id: IMPLICIT }, name: "UNKNOWN_ACCOUNT" },
                              code: -32000,
                              message: "Server error",
                              data: `account ${IMPLICIT} does not exist while viewing`,
                          },
                      }),
            );

            await expect(buildTransaction(testnet.chain, { ...request, signerId: IMPLICIT })).rejects.toThrow(
                new Error(`NEAR Auth account ${IMPLICIT} has no NEAR on testnet yet. Send testnet NEAR to it, then try again.`),
            );
            expect(calls.map((call) => (call.body.params as { request_type?: string }).request_type)).toEqual([
                undefined,
                "view_access_key",
            ]);
        });

        it("passes any other failure of the key read through, without asking whether the implicit account exists", async () => {
            const calls = mockFetch(({ body }) =>
                body.method === "block"
                    ? json({ jsonrpc: "2.0", id: 0, result: { header: { hash: "11111111111111111111111111111111" } } })
                    : json({ message: "bad request" }, 400),
            );

            await expect(buildTransaction(testnet.chain, { ...request, signerId: IMPLICIT })).rejects.toThrow(/^400 RPC Error/);
            expect(calls.map((call) => call.body.method)).toEqual(["block", "query"]);
        });
    });
});

describe("buildDelegateAction", () => {
    const request = {
        signerId: "alice.testnet",
        publicKey: DERIVED_KEY,
        receiverId: "bob.testnet",
        actions: [actionCreators.transfer(1n)],
    };

    /**
     * Stubs a node whose latest final block is at height 1000 and whose access key is at nonce 41.
     * @returns The recorded requests, updated as they arrive.
     */
    const mockNode = () =>
        mockFetch(({ body }) =>
            json({
                jsonrpc: "2.0",
                id: 0,
                result:
                    body.method === "block"
                        ? { header: { hash: "11111111111111111111111111111111", height: 1000 } }
                        : { nonce: 41, permission: "FullAccess" },
            }),
        );

    it("numbers it one past the access key's nonce and lets a relayer submit it for 1,000 blocks", async () => {
        const calls = mockNode();

        const built = await buildDelegateAction(testnet.chain, request);

        expect(built.senderId).toBe("alice.testnet");
        expect(built.receiverId).toBe("bob.testnet");
        expect(built.publicKey.toString()).toBe(DERIVED_KEY);
        expect(built.nonce).toBe(42n);
        expect(built.maxBlockHeight).toBe(2000n);
        expect(calls.map((call) => call.body.params)).toEqual([
            { finality: "final" },
            { request_type: "view_access_key", finality: "optimistic", account_id: "alice.testnet", public_key: DERIVED_KEY },
        ]);
    });

    it("keeps the nonce a batch assigns without reading the access key", async () => {
        const calls = mockNode();

        await expect(buildDelegateAction(testnet.chain, { ...request, nonce: 7n })).resolves.toMatchObject({ nonce: 7n });
        expect(calls.map((call) => call.body.method)).toEqual(["block"]);
    });

    it("refuses a delegate action over 1,024 bytes", async () => {
        mockNode();
        const actions = [actionCreators.functionCall("m", new Uint8Array(1100), 1n, 0n)];

        await expect(buildDelegateAction(testnet.chain, { ...request, actions })).rejects.toThrow(
            /^NEAR Auth can sign up to 1024 bytes\. This one is \d+\.$/,
        );
    });
});
