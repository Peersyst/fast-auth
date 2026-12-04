import { KeyType, PublicKey } from "@near-js/crypto";
import {
    actionCreators,
    createTransaction,
    DelegateAction,
    encodeDelegateAction,
    encodeSignedDelegate,
    Signature,
    SignedDelegate,
} from "@near-js/transactions";

import * as auth0 from "../../src/auth0";
import * as near from "../../src/near";
import { relaySignature } from "../../src/relayer";
import { pickAccount } from "../../src/ui";
import { dappSetsClientId, json, mockUrlFetch } from "../mocks";

jest.mock("../../src/auth0", () => ({ ...jest.requireActual("../../src/auth0"), authorize: jest.fn() }));
jest.mock("../../src/relayer", () => ({ relaySignature: jest.fn(async () => new Uint8Array(64)) }));
jest.mock("../../src/near", () => ({
    ...jest.requireActual("../../src/near"),
    buildTransaction: jest.fn(),
    buildDelegateAction: jest.fn(),
    broadcast: jest.fn(),
    derivePublicKey: jest.fn(),
    findAccountIds: jest.fn(),
}));
jest.mock("../../src/ui", () => ({ ...jest.requireActual("../../src/ui"), pickAccount: jest.fn() }));

const publicKey = "ed25519:22skMptHjFWNyuEWY22ftn2AbLPSYpmYwGJRGwpNHbTV";
const session = { auth0Domain: "login.testnet.fast-auth.com", sub: "google-oauth2|1", accountId: "alice.testnet", publicKey };
const productionSession = { ...session, auth0Domain: "login.auth.near.org" };
const implicitAccountId = "0f56a5f028dfc089ec7c39c1183b321b4d8f89ba5bec9e1762803cc2491f6ef8";
const testnetKey = "session:testnet";
const mainnetKey = "session:mainnet";
const transfer = { type: "Transfer", params: { deposit: "1" } };
const toBob = { network: "testnet", transactions: [{ receiverId: "bob.testnet", actions: [transfer] }] };
const bobTransaction = createTransaction(
    "alice.testnet",
    PublicKey.from(publicKey),
    "bob.testnet",
    1n,
    [actionCreators.transfer(1n)],
    new Uint8Array(32),
);

type Wallet = {
    signIn: (params: object) => Promise<unknown>;
    signInAndSignMessage: (params: object) => Promise<unknown>;
    signMessage: (params: object) => Promise<unknown>;
    signOut: (params: object) => Promise<void>;
    getAccounts: (params: object) => Promise<unknown>;
    signAndSendTransaction: (params: object) => Promise<unknown>;
    signAndSendTransactions: (params: object) => Promise<unknown>;
    signDelegateActions: (params: object) => Promise<unknown>;
};
let wallet: Wallet;
const store = new Map<string, string>();
let fetches: string[];
let clientIdReads: jest.Mock;

/**
 * Makes Auth0 sign the user in as the test session's Auth0 user.
 */
const signInAsGoogleUser = () => {
    const idToken = `x.${Buffer.from(JSON.stringify({ sub: session.sub })).toString("base64")}.x`;
    // Without an audience Auth0 answers with an opaque access token.
    jest.mocked(auth0.authorize).mockResolvedValue({ accessToken: "opaque-access-token", idToken });
};

/**
 * Makes Auth0 answer with a token that carries the given claims.
 * @param claims Builds the claims from the payload the wallet asked to approve.
 */
const approveWith = (claims: (requested: number[]) => object) => {
    jest.mocked(auth0.authorize).mockImplementation(async (_config, params) => {
        const requested = Object.values(params.extraParams!)[0].split(",").map(Number);
        const accessToken = `x.${Buffer.from(JSON.stringify(claims(requested))).toString("base64")}.x`;
        return { accessToken, idToken: "id-token" };
    });
};

beforeAll(() => {
    Object.assign(window.selector, {
        ready: (registered: Wallet) => (wallet = registered),
        storage: {
            get: async (key: string) => store.get(key) ?? null,
            set: async (key: string, value: string) => void store.set(key, value),
        },
    });
    jest.isolateModules(() => require("../../src/index"));
});

beforeEach(() => {
    store.clear();
    store.set(testnetKey, JSON.stringify(session));
    jest.clearAllMocks();
    fetches = mockUrlFetch(() => json({}));
    clientIdReads = dappSetsClientId(undefined);
    jest.mocked(auth0.authorize).mockReset();
    jest.mocked(near.derivePublicKey).mockResolvedValue(publicKey);
    jest.mocked(near.findAccountIds).mockResolvedValue([]);
    jest.mocked(near.broadcast).mockReset();
    jest.mocked(near.buildTransaction).mockImplementation(async (_network, params) =>
        createTransaction(
            params.signerId,
            PublicKey.from(params.publicKey),
            params.receiverId,
            params.nonce ?? 1n,
            params.actions,
            new Uint8Array(32),
        ),
    );
    approveWith((requested) => ({ sub: session.sub, fatxn: requested }));
});

describe("signAndSendTransactions", () => {
    it("asks Auth0 to approve the dapp's transaction, relays the access token it answers with and returns the outcome", async () => {
        const outcome = { status: { SuccessValue: "" }, transaction_outcome: { id: "OnlyTxHash" } };
        jest.mocked(near.broadcast).mockResolvedValueOnce(outcome as never);
        const payload = Array.from(bobTransaction.encode());

        await expect(wallet.signAndSendTransactions(toBob)).resolves.toEqual([outcome]);
        expect(jest.mocked(auth0.authorize).mock.calls.map(([, params]) => params)).toEqual([
            {
                audience: "auth0.jwt.fast-auth.testnet",
                scope: "openid transaction:sign",
                extraParams: { transaction: payload.join(",") },
                popupBlockedPrompt: { title: "Approve this transaction", button: "Review in NEAR Auth" },
            },
        ]);
        expect(jest.mocked(relaySignature).mock.calls).toEqual([
            [
                expect.objectContaining({ auth0Domain: "login.testnet.fast-auth.com" }),
                `x.${Buffer.from(JSON.stringify({ sub: session.sub, fatxn: payload })).toString("base64")}.x`,
                payload,
                publicKey,
            ],
        ]);
    });

    it("broadcasts the approved transaction with the signature the relayer returned", async () => {
        const relayed = Uint8Array.from({ length: 64 }, (_, index) => index + 1);
        jest.mocked(relaySignature).mockResolvedValueOnce(relayed);
        jest.mocked(near.broadcast).mockResolvedValueOnce({ status: { SuccessValue: "" }, transaction_outcome: { id: "Tx" } } as never);

        await wallet.signAndSendTransactions(toBob);

        const [[, signedTransaction]] = jest.mocked(near.broadcast).mock.calls;
        expect(Array.from(signedTransaction.transaction.encode())).toEqual(Array.from(bobTransaction.encode()));
        expect(signedTransaction.signature.signatureType).toBe(KeyType.ED25519);
        expect(Array.from(signedTransaction.signature.data)).toEqual(Array.from(relayed));
    });

    it("broadcasts each transaction of a batch with its own signature", async () => {
        jest.mocked(relaySignature).mockResolvedValueOnce(new Uint8Array(64).fill(1)).mockResolvedValueOnce(new Uint8Array(64).fill(2));
        jest.mocked(near.broadcast).mockResolvedValue({ status: { SuccessValue: "" }, transaction_outcome: { id: "Tx" } } as never);

        await wallet.signAndSendTransactions({ ...toBob, transactions: [toBob.transactions[0], toBob.transactions[0]] });

        const broadcast = jest.mocked(near.broadcast).mock.calls.map(([, { transaction, signature }]) => ({
            nonce: Number(transaction.nonce),
            signature: Array.from(signature.data),
        }));
        expect(broadcast).toEqual([
            { nonce: 1, signature: Array(64).fill(1) },
            { nonce: 2, signature: Array(64).fill(2) },
        ]);
    });

    it("numbers the second transaction of a batch one past the first", async () => {
        jest.mocked(near.buildTransaction).mockImplementation(async (_network, params) =>
            createTransaction(params.signerId, PublicKey.from(publicKey), params.receiverId, params.nonce ?? 41n, [], new Uint8Array(32)),
        );
        jest.mocked(near.broadcast).mockResolvedValue({ status: { SuccessValue: "" }, transaction_outcome: { id: "Tx" } } as never);

        await wallet.signAndSendTransactions({ ...toBob, transactions: [toBob.transactions[0], toBob.transactions[0]] });

        expect(jest.mocked(relaySignature).mock.calls.map(([, , payload]) => payload)).toEqual(
            [41n, 42n].map((nonce) =>
                Array.from(
                    createTransaction("alice.testnet", PublicKey.from(publicKey), "bob.testnet", nonce, [], new Uint8Array(32)).encode(),
                ),
            ),
        );
    });

    it("refuses a payload other than the one it asked Auth0 to approve", async () => {
        approveWith(() => ({ sub: session.sub, fatxn: [1, 2, 3] }));

        await expect(wallet.signAndSendTransactions(toBob)).rejects.toThrow("NEAR Auth approved a different request");
        expect(relaySignature).not.toHaveBeenCalled();
    });

    it("refuses an approval given by another Auth0 account", async () => {
        approveWith((requested) => ({ sub: "google-oauth2|2", fatxn: requested }));

        await expect(wallet.signAndSendTransactions(toBob)).rejects.toThrow(
            "NEAR Auth approved as a different account. Sign out and sign in again.",
        );
        expect(relaySignature).not.toHaveBeenCalled();
    });

    it("refuses a token that carries no approved payload", async () => {
        approveWith(() => ({ sub: session.sub }));

        await expect(wallet.signAndSendTransactions(toBob)).rejects.toThrow("NEAR Auth returned no approved payload");
        expect(relaySignature).not.toHaveBeenCalled();
    });

    it("names the transactions that already executed when a later one fails", async () => {
        jest.mocked(near.broadcast)
            .mockResolvedValueOnce({ status: { SuccessValue: "" }, transaction_outcome: { id: "FirstTxHash" } } as never)
            .mockRejectedValueOnce(new Error("NEAR Auth could not confirm transaction SecondTxHash."));

        await expect(
            wallet.signAndSendTransactions({
                network: "testnet",
                transactions: [
                    { receiverId: "bob.testnet", actions: [transfer] },
                    { receiverId: "carol.testnet", actions: [transfer] },
                ],
            }),
        ).rejects.toThrow("NEAR Auth executed FirstTxHash before this error: NEAR Auth could not confirm transaction SecondTxHash.");
    });

    it("stops a batch at a transaction that failed on chain and returns the outcomes up to it", async () => {
        const first = { status: { SuccessValue: "" }, transaction_outcome: { id: "FirstTxHash" } };
        const failed = { status: { Failure: { ActionError: { index: 0 } } }, transaction_outcome: { id: "SecondTxHash" } };
        jest.mocked(near.broadcast)
            .mockResolvedValueOnce(first as never)
            .mockResolvedValueOnce(failed as never);
        const three = { ...toBob, transactions: [toBob.transactions[0], toBob.transactions[0], toBob.transactions[0]] };

        await expect(wallet.signAndSendTransactions(three)).resolves.toEqual([first, failed]);
        expect(near.broadcast).toHaveBeenCalledTimes(2);
        expect(relaySignature).toHaveBeenCalledTimes(2);
    });

    it("stops a batch whose first transaction failed on chain before signing the next", async () => {
        const failed = { status: { Failure: { ActionError: { index: 0 } } }, transaction_outcome: { id: "FirstTxHash" } };
        jest.mocked(near.broadcast).mockResolvedValueOnce(failed as never);
        const two = { ...toBob, transactions: [toBob.transactions[0], toBob.transactions[0]] };

        await expect(wallet.signAndSendTransactions(two)).resolves.toEqual([failed]);
        expect(near.broadcast).toHaveBeenCalledTimes(1);
        expect(relaySignature).toHaveBeenCalledTimes(1);
    });

    it("returns every outcome of a batch whose last transaction failed on chain", async () => {
        const first = { status: { SuccessValue: "" }, transaction_outcome: { id: "FirstTxHash" } };
        const failed = { status: { Failure: { ActionError: { index: 0 } } }, transaction_outcome: { id: "SecondTxHash" } };
        jest.mocked(near.broadcast)
            .mockResolvedValueOnce(first as never)
            .mockResolvedValueOnce(failed as never);
        const two = { ...toBob, transactions: [toBob.transactions[0], toBob.transactions[0]] };

        await expect(wallet.signAndSendTransactions(two)).resolves.toEqual([first, failed]);
    });

    it("refuses to sign when signed out", async () => {
        store.clear();

        await expect(wallet.signAndSendTransactions(toBob)).rejects.toThrow("NEAR Auth is not signed in");
        expect(auth0.authorize).not.toHaveBeenCalled();
    });

    it("refuses to sign as an account other than the signed-in one", async () => {
        await expect(wallet.signAndSendTransactions({ ...toBob, signerId: "carol.testnet" })).rejects.toThrow(
            "NEAR Auth is not signed in as carol.testnet",
        );
        expect(auth0.authorize).not.toHaveBeenCalled();
    });

    it("refuses to add a gas key, as NEAR Connect sends it, before asking for an approval", async () => {
        const addGasKey = {
            type: "AddKey",
            params: { publicKey, accessKey: { permission: "FullAccess" }, gasKeyInfo: { balance: "0", numNonces: 4 } },
        };

        await expect(
            wallet.signAndSendTransactions({ network: "testnet", transactions: [{ receiverId: "alice.testnet", actions: [addGasKey] }] }),
        ).rejects.toThrow("NEAR Auth cannot add a gas key");
        expect(auth0.authorize).not.toHaveBeenCalled();
    });

    it.each([
        ["as getAccounts returns it", publicKey],
        ["without its key type prefix", "22skMptHjFWNyuEWY22ftn2AbLPSYpmYwGJRGwpNHbTV"],
    ])("refuses to delete the signed-in key of the signed-in account %s before asking for an approval", async (_form, key) => {
        const deleteOwnKey = { type: "DeleteKey", params: { publicKey: key } };

        await expect(
            wallet.signAndSendTransactions({
                network: "testnet",
                transactions: [{ receiverId: "alice.testnet", actions: [transfer, deleteOwnKey] }],
            }),
        ).rejects.toThrow(new Error("NEAR Auth cannot delete the key that controls this account"));
        expect(jest.mocked(auth0.authorize).mock.calls).toEqual([]);
    });

    it("still deletes another key of the signed-in account", async () => {
        const outcome = { status: { SuccessValue: "" }, transaction_outcome: { id: "DeleteKeyTx" } };
        jest.mocked(near.broadcast).mockResolvedValueOnce(outcome as never);
        const otherKey = "ed25519:6E8sCci9badyRkXb3JoRpBj5p8C6Tw41ELDZoiihKEtp";

        await expect(
            wallet.signAndSendTransactions({
                network: "testnet",
                transactions: [{ receiverId: "alice.testnet", actions: [{ type: "DeleteKey", params: { publicKey: otherKey } }] }],
            }),
        ).resolves.toEqual([outcome]);
        expect(jest.mocked(auth0.authorize).mock.calls).toHaveLength(1);
    });

    it("passes the error through unchanged when nothing executed yet", async () => {
        jest.mocked(near.broadcast).mockRejectedValueOnce(new Error("NEAR Auth could not confirm transaction OnlyTxHash."));

        await expect(wallet.signAndSendTransactions(toBob)).rejects.toThrow(/^NEAR Auth could not confirm transaction OnlyTxHash\.$/);
    });
});

describe("signAndSendTransaction", () => {
    it("returns the outcome of its one transaction", async () => {
        const outcome = { status: { SuccessValue: "" }, transaction_outcome: { id: "OnlyTxHash" } };
        jest.mocked(near.broadcast).mockResolvedValueOnce(outcome as never);

        await expect(
            wallet.signAndSendTransaction({ network: "testnet", receiverId: "bob.testnet", actions: [transfer] }),
        ).resolves.toEqual(outcome);
    });

    it("returns the outcome of a transaction that failed on chain, as NEAR Connect's other wallets do", async () => {
        const failed = { status: { Failure: { ActionError: { index: 0 } } }, transaction_outcome: { id: "OnlyTxHash" } };
        jest.mocked(near.broadcast).mockResolvedValueOnce(failed as never);

        await expect(
            wallet.signAndSendTransaction({ network: "testnet", receiverId: "bob.testnet", actions: [transfer] }),
        ).resolves.toEqual(failed);
    });
});

describe("message signing", () => {
    const nonce = Uint8Array.from({ length: 32 }, (_, index) => index);
    const message = { message: "hi ✓", recipient: "app", nonce };
    // The NEP-413 tag, then the message, the nonce, the recipient and no callback URL.
    const payload = [
        ...[0x9d, 0x01, 0x00, 0x80],
        ...[6, 0, 0, 0, 0x68, 0x69, 0x20, 0xe2, 0x9c, 0x93],
        ...Array.from(nonce),
        ...[3, 0, 0, 0, 0x61, 0x70, 0x70],
        0,
    ];
    const relayed = Uint8Array.from({ length: 64 }, (_, index) => index + 1);
    const signedMessage = { accountId: "alice.testnet", publicKey, signature: Buffer.from(relayed).toString("base64") };

    it("asks Auth0 to approve the NEP-413 message and returns the relayer's signature in base64", async () => {
        jest.mocked(relaySignature).mockResolvedValueOnce(relayed);

        await expect(wallet.signMessage({ network: "testnet", ...message })).resolves.toEqual(signedMessage);
        expect(jest.mocked(auth0.authorize).mock.calls.map(([, params]) => params)).toEqual([
            {
                audience: "auth0.jwt.fast-auth.testnet",
                scope: "openid transaction:sign",
                extraParams: { nep413: payload.join(",") },
                popupBlockedPrompt: { title: "Sign this message", button: "Review in NEAR Auth" },
            },
        ]);
        expect(jest.mocked(relaySignature).mock.calls[0].slice(2)).toEqual([payload, publicKey]);
    });

    it.each([
        ["a nonce that is not 32 bytes", { ...message, nonce: new Uint8Array(31) }, "NEP-413 nonce must be 32 bytes, got 31"],
        ["a message over 1,024 bytes", { ...message, message: "x".repeat(1100) }, /^NEAR Auth can sign up to 1024 bytes\./],
    ])("refuses %s before opening a popup", async (_case, params, refusal) => {
        await expect(wallet.signMessage({ network: "testnet", ...params })).rejects.toThrow(refusal);
        expect(auth0.authorize).not.toHaveBeenCalled();
    });

    it("refuses an approval for a different message", async () => {
        approveWith(() => ({ sub: session.sub, fatxn: [1, 2, 3] }));

        await expect(wallet.signMessage({ network: "testnet", ...message })).rejects.toThrow("NEAR Auth approved a different request");
        expect(relaySignature).not.toHaveBeenCalled();
    });

    it("refuses to sign when signed out", async () => {
        store.clear();

        await expect(wallet.signMessage({ network: "testnet", ...message })).rejects.toThrow("NEAR Auth is not signed in");
        expect(auth0.authorize).not.toHaveBeenCalled();
    });

    describe("during sign in", () => {
        const idToken = `x.${Buffer.from(JSON.stringify({ sub: session.sub })).toString("base64")}.x`;

        /**
         * Makes Auth0 sign the user in, then answer the message approval with the given claims.
         * @param claims Builds the approval's claims from the payload the wallet asked to approve.
         * @returns The mocked authorize function.
         */
        const signInThenApprove = (claims: (requested: number[]) => object) =>
            jest.mocked(auth0.authorize).mockImplementation(async (_config, params) => {
                if (!params.extraParams) return { accessToken: "opaque-access-token", idToken };
                const requested = params.extraParams.nep413.split(",").map(Number);
                return { accessToken: `x.${Buffer.from(JSON.stringify(claims(requested))).toString("base64")}.x`, idToken: "id-token" };
            });

        beforeEach(() => store.clear());

        it("signs the user in, then the message, and keeps the session once the message is signed", async () => {
            signInThenApprove((requested) => ({ sub: session.sub, fatxn: requested }));
            jest.mocked(relaySignature).mockResolvedValueOnce(relayed);

            await expect(wallet.signInAndSignMessage({ network: "testnet", messageParams: message })).resolves.toEqual([
                { accountId: implicitAccountId, publicKey, signedMessage: { ...signedMessage, accountId: implicitAccountId } },
            ]);
            await expect(wallet.getAccounts({ network: "testnet" })).resolves.toEqual([{ accountId: implicitAccountId, publicKey }]);
        });

        it("keeps no session when the message is not signed", async () => {
            signInThenApprove(() => ({ sub: session.sub, fatxn: [1, 2, 3] }));

            await expect(wallet.signInAndSignMessage({ network: "testnet", messageParams: message })).rejects.toThrow(
                "NEAR Auth approved a different request",
            );
            expect([...store.keys()]).toEqual([]);
        });
    });
});

describe("signDelegateActions", () => {
    const toBobDelegate = { network: "testnet", delegateActions: [{ receiverId: "bob.testnet", actions: [transfer] }] };
    const relayed = Uint8Array.from({ length: 64 }, (_, index) => index + 1);

    /**
     * Builds the delegate action the wallet should build for a request.
     * @param receiverId The receiver.
     * @param nonce The nonce.
     * @param actions The NEAR actions.
     * @returns The delegate action.
     */
    const delegateTo = (receiverId: string, nonce: bigint, actions = [actionCreators.transfer(1n)]) =>
        new DelegateAction({
            senderId: "alice.testnet",
            receiverId,
            actions,
            nonce,
            maxBlockHeight: 2000n,
            publicKey: PublicKey.from(publicKey),
        });

    beforeEach(() => {
        jest.mocked(near.buildDelegateAction).mockImplementation(async (_chain, params) =>
            delegateTo(params.receiverId, params.nonce ?? 1n, params.actions),
        );
    });

    it("asks Auth0 to approve the delegate action and returns it signed, borsh-encoded in base64", async () => {
        jest.mocked(relaySignature).mockResolvedValueOnce(relayed);
        const delegateAction = delegateTo("bob.testnet", 1n);
        const signedDelegate = new SignedDelegate({
            delegateAction,
            signature: new Signature({ keyType: KeyType.ED25519, data: relayed }),
        });

        await expect(wallet.signDelegateActions(toBobDelegate)).resolves.toEqual({
            signedDelegateActions: [Buffer.from(encodeSignedDelegate(signedDelegate)).toString("base64")],
        });
        expect(jest.mocked(auth0.authorize).mock.calls.map(([, params]) => params)).toEqual([
            {
                audience: "auth0.jwt.fast-auth.testnet",
                scope: "openid transaction:sign",
                extraParams: { delegateAction: Array.from(encodeDelegateAction(delegateAction)).join(",") },
                popupBlockedPrompt: { title: "Approve this delegate action", button: "Review in NEAR Auth" },
            },
        ]);
    });

    it("numbers the second delegate action of a batch one past the first, and has each approved", async () => {
        const two = {
            network: "testnet",
            delegateActions: [toBobDelegate.delegateActions[0], { receiverId: "carol.testnet", actions: [transfer] }],
        };

        const { signedDelegateActions } = (await wallet.signDelegateActions(two)) as { signedDelegateActions: string[] };

        expect(signedDelegateActions).toHaveLength(2);
        expect(jest.mocked(near.buildDelegateAction).mock.calls.map(([, params]) => params.nonce)).toEqual([undefined, 2n]);
        expect(auth0.authorize).toHaveBeenCalledTimes(2);
    });

    it("builds every delegate action before the first approval popup", async () => {
        jest.mocked(near.buildDelegateAction)
            .mockImplementationOnce(async (_chain, params) => delegateTo(params.receiverId, 1n))
            .mockRejectedValueOnce(new Error("NEAR Auth can sign up to 1024 bytes. This one is 2000."));
        const two = { network: "testnet", delegateActions: [toBobDelegate.delegateActions[0], toBobDelegate.delegateActions[0]] };

        await expect(wallet.signDelegateActions(two)).rejects.toThrow("NEAR Auth can sign up to 1024 bytes. This one is 2000.");
        expect(auth0.authorize).not.toHaveBeenCalled();
    });

    it("refuses to delete the key that controls the signed-in account", async () => {
        const deleteOwnKey = { type: "DeleteKey", params: { publicKey } };

        await expect(
            wallet.signDelegateActions({ network: "testnet", delegateActions: [{ receiverId: "alice.testnet", actions: [deleteOwnKey] }] }),
        ).rejects.toThrow("NEAR Auth cannot delete the key that controls this account");
        expect(auth0.authorize).not.toHaveBeenCalled();
    });

    it("refuses an approval for a different delegate action", async () => {
        approveWith(() => ({ sub: session.sub, fatxn: [1, 2, 3] }));

        await expect(wallet.signDelegateActions(toBobDelegate)).rejects.toThrow("NEAR Auth approved a different request");
        expect(relaySignature).not.toHaveBeenCalled();
    });
});

describe("the tenant that made the session", () => {
    it.each([
        ["a sandbox session when the dapp now sets a client", session, "client-1"],
        ["a production session when the dapp no longer sets a client", productionSession, undefined],
    ])("treats %s as signed out on signAndSendTransactions", async (_case, stored, clientId) => {
        store.set(testnetKey, JSON.stringify(stored));
        dappSetsClientId(clientId);

        await expect(wallet.signAndSendTransactions(toBob)).rejects.toThrow(
            new Error("NEAR Auth was signed in with another login on this dapp. Sign out and sign in again."),
        );
        expect(jest.mocked(auth0.authorize).mock.calls).toEqual([]);
    });

    it("lists the stored account whichever tenant made it, without reading the client ID or calling the network", async () => {
        store.set(mainnetKey, JSON.stringify(productionSession));

        await expect(wallet.getAccounts({ network: "testnet" })).resolves.toEqual([{ accountId: "alice.testnet", publicKey }]);
        await expect(wallet.getAccounts({ network: "mainnet" })).resolves.toEqual([{ accountId: "alice.testnet", publicKey }]);
        expect(clientIdReads.mock.calls).toEqual([]);
        expect(fetches).toEqual([]);
    });
});

describe("sign in", () => {
    beforeEach(() => {
        store.clear();
        signInAsGoogleUser();
    });

    it("asks for a login prompt", async () => {
        await wallet.signIn({ network: "testnet" });

        expect(jest.mocked(auth0.authorize).mock.calls[0][1]).toEqual({
            scope: "openid",
            popupBlockedPrompt: { title: "Sign in with NEAR Auth", button: "Continue" },
            prompt: "login",
        });
    });

    it("remembers the account it signed in to", async () => {
        await expect(wallet.signIn({ network: "testnet" })).resolves.toEqual([{ accountId: implicitAccountId, publicKey }]);

        await expect(wallet.getAccounts({ network: "testnet" })).resolves.toEqual([{ accountId: implicitAccountId, publicKey }]);
    });

    it("signs in to the only account the indexer lists, without asking", async () => {
        jest.mocked(near.findAccountIds).mockResolvedValue(["alice.testnet"]);

        await expect(wallet.signIn({ network: "testnet" })).resolves.toEqual([{ accountId: "alice.testnet", publicKey }]);
        expect(pickAccount).not.toHaveBeenCalled();
    });

    it("signs in to the account the user picks when the indexer lists two", async () => {
        jest.mocked(near.findAccountIds).mockResolvedValue(["a.testnet", "b.testnet"]);
        jest.mocked(pickAccount).mockResolvedValue("b.testnet");

        await expect(wallet.signIn({ network: "testnet" })).resolves.toEqual([{ accountId: "b.testnet", publicKey }]);
        expect(jest.mocked(pickAccount).mock.calls).toEqual([[["a.testnet", "b.testnet"]]]);
    });

    it("refuses an ID token that names no user", async () => {
        const idToken = `x.${Buffer.from(JSON.stringify({})).toString("base64")}.x`;
        jest.mocked(auth0.authorize).mockReset().mockResolvedValue({ accessToken: idToken, idToken });

        await expect(wallet.signIn({ network: "testnet" })).rejects.toThrow("NEAR Auth returned no subject");
        expect(near.derivePublicKey).not.toHaveBeenCalled();
    });

    it("refuses to add a function call key during sign in", async () => {
        await expect(wallet.signIn({ network: "testnet", addFunctionCallKey: { contractId: "c.testnet" } })).rejects.toThrow(
            "NEAR Auth cannot add a function call access key during sign in",
        );
        expect(auth0.authorize).not.toHaveBeenCalled();
    });
});

describe("a mainnet dapp that sets no client ID", () => {
    beforeEach(() => {
        store.set(mainnetKey, JSON.stringify(productionSession));
    });

    it("still lists the signed-in account, so NEAR Connect's disconnect reaches signOut", async () => {
        await expect(wallet.getAccounts({ network: "mainnet" })).resolves.toEqual([{ accountId: "alice.testnet", publicKey }]);
    });

    it("lists no accounts when signed out", async () => {
        store.delete(mainnetKey);

        await expect(wallet.getAccounts({ network: "mainnet" })).resolves.toEqual([]);
    });

    it.each([
        ["is not JSON", "{not json"],
        ["is JSON null", "null"],
        ["lacks the public key", JSON.stringify({ auth0Domain: "login.auth.near.org", sub: session.sub, accountId: session.accountId })],
        ["lacks the tenant", JSON.stringify({ sub: session.sub, accountId: session.accountId, publicKey })],
        ["holds a non-string account", JSON.stringify({ ...productionSession, accountId: 7 })],
    ])("lists no accounts when the stored session %s", async (_case, stored) => {
        store.set(mainnetKey, stored);

        await expect(wallet.getAccounts({ network: "mainnet" })).resolves.toEqual([]);
    });

    it("still signs the user out", async () => {
        await expect(wallet.signOut({ network: "mainnet" })).resolves.toBeUndefined();
        expect(fetches).toEqual([]);
    });
});
