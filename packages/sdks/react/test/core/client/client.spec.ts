import { JavascriptProvider } from "@fast-auth-near/javascript-provider";
import { Connection, KeyPair } from "near-api-js";
import { createTransaction } from "near-api-js/lib/transaction";
import { base_encode } from "near-api-js/lib/utils/serialize";
import { FastAuthClient } from "../../../src/core/client/client";
import { IFastAuthProvider } from "../../../src/core/client/providers/fast-auth.provider";

describe("FastAuthClient connections", () => {
    const testnetBlockHash = new Uint8Array(32).fill(1);
    const mainnetBlockHash = new Uint8Array(32).fill(2);
    const stubConnection = (networkId: string, blockHash: Uint8Array) => {
        const provider = {
            query: jest.fn().mockResolvedValue({ result: Buffer.from(JSON.stringify(`ed25519:key-from-${networkId}`)) }),
            sendTransaction: jest.fn().mockResolvedValue({ sentTo: networkId }),
            block: jest.fn(async ({ blockId }: { blockId: string }) => {
                if (blockId !== base_encode(blockHash)) throw new Error("DB Not Found Error");
            }),
        };
        return { connection: { networkId, provider } as unknown as Connection, provider };
    };
    const relayerUrl = "https://relayer.example/api/relayer/fast-auth";
    const provider = {
        login: jest.fn(),
        logout: jest.fn(),
        isLoggedIn: jest.fn().mockResolvedValue(true),
        getPath: jest.fn().mockResolvedValue("jwt#https://login.auth.near.org/#user-1"),
        requestTransactionSignature: jest.fn().mockResolvedValue({ userId: "user-1" }),
        requestDelegateActionSignature: jest.fn().mockResolvedValue({ userId: "user-1" }),
        getSignatureRequest: jest.fn().mockResolvedValue({
            user: { userId: "user-1" },
            signatureRequest: {
                guardId: "jwt#https://login.auth.near.org/",
                verifyPayload: "token",
                signPayload: new Uint8Array([1, 2, 3]),
            },
        }),
    };
    const publicKey = KeyPair.fromRandom("ed25519").getPublicKey();
    const testnetTransaction = createTransaction("user.testnet", publicKey, "receiver.testnet", 1, [], testnetBlockHash);
    const mainnetTransaction = createTransaction("user.testnet", publicKey, "receiver.testnet", 1, [], mainnetBlockHash);
    const fetchMock = jest.fn();
    const splitSigner = async (signingProvider: IFastAuthProvider = provider) => {
        const mainnet = stubConnection("mainnet", mainnetBlockHash);
        const testnet = stubConnection("testnet", testnetBlockHash);
        const signer = await new FastAuthClient(signingProvider, mainnet.connection, "mainnet", relayerUrl, testnet.connection).getSigner();
        return { mainnet, testnet, signer };
    };

    beforeEach(() => {
        jest.clearAllMocks();
        fetchMock.mockResolvedValue({
            ok: true,
            json: async () => ({
                result: { status: { SuccessValue: Buffer.from(JSON.stringify({ signature: new Array(64).fill(7) })).toString("base64") } },
            }),
        });
        global.fetch = fetchMock;
    });

    it("on one connection, derives the key with fast-auth.testnet, sends there, and relays delegate actions", async () => {
        const testnet = stubConnection("testnet", testnetBlockHash);
        const signer = await new FastAuthClient(provider, testnet.connection, "testnet", relayerUrl).getSigner();

        expect(await signer.getPublicKey()).toBe("ed25519:key-from-testnet");
        expect(testnet.provider.query).toHaveBeenCalledWith({
            request_type: "call_function",
            account_id: "v1.signer-prod.testnet",
            method_name: "derived_public_key",
            args_base64: Buffer.from(
                JSON.stringify({ path: "jwt#https://login.auth.near.org/#user-1", predecessor: "fast-auth.testnet", domain_id: 1 }),
            ).toString("base64"),
            finality: "final",
        });
        expect(await signer.signAndSendTransaction({ transaction: testnetTransaction } as any)).toEqual({ sentTo: "testnet" });
        expect(await signer.requestDelegateActionSignature({ delegateAction: {} })).toEqual({ userId: "user-1" });
        await signer.signAndSendDelegateAction({ receiverId: "receiver.testnet" } as any);
        expect(fetchMock).toHaveBeenCalledWith(`${relayerUrl}/sign-delegate-tx`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                guard_id: "jwt#https://login.auth.near.org/",
                verify_payload: "token",
                sign_payload: [1, 2, 3],
                algorithm: "eddsa",
                receiver_id: "receiver.testnet",
            }),
        });
    });

    it("on one connection, creates accounts through the relayer and never looks up a transaction's block", async () => {
        const testnet = stubConnection("testnet", testnetBlockHash);
        const signer = await new FastAuthClient(provider, testnet.connection, "testnet", relayerUrl).getSigner();
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ hash: "created-hash" }) });

        expect(await signer.createAccount("user.testnet")).toBe("created-hash");
        expect(fetchMock).toHaveBeenCalledWith(`${relayerUrl}/create-account`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ accountId: "user.testnet", publicKey: "ed25519:key-from-testnet" }),
        });
        expect(await signer.requestTransactionSignature({ transaction: mainnetTransaction })).toEqual({ userId: "user-1" });
        expect(provider.requestTransactionSignature).toHaveBeenCalledWith({ transaction: mainnetTransaction });
        expect(testnet.provider.block).toHaveBeenCalledTimes(0);
    });

    it("derives the key on the signing connection, signs through the relayer, and sends on the account connection", async () => {
        const { mainnet, testnet, signer } = await splitSigner();

        expect(await signer.getPublicKey()).toBe("ed25519:key-from-mainnet");
        expect(await signer.signAndSendTransaction({ transaction: testnetTransaction } as any)).toEqual({ sentTo: "testnet" });
        expect(fetchMock).toHaveBeenCalledWith(`${relayerUrl}/sign-tx`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                guard_id: "jwt#https://login.auth.near.org/",
                verify_payload: "token",
                sign_payload: [1, 2, 3],
                algorithm: "eddsa",
            }),
        });
        const sent = testnet.provider.sendTransaction.mock.calls[0][0];
        expect(sent.transaction).toBe(testnetTransaction);
        expect(Buffer.from(sent.signature.data)).toEqual(Buffer.alloc(64, 7));
        expect(mainnet.provider.sendTransaction).toHaveBeenCalledTimes(0);
    });

    it("relays the signature request the real JavascriptProvider returns", async () => {
        const signingToken = `header.${Buffer.from('{"fatxn":[1,2,3]}').toString("base64url")}.signature`;
        const javascriptProvider = new JavascriptProvider({ network: "mainnet", clientId: "production-client-id" });
        const auth0 = (javascriptProvider as unknown as { client: Record<string, (...args: any[]) => Promise<unknown>> }).client;
        jest.spyOn(auth0, "isAuthenticated").mockResolvedValue(true);
        jest.spyOn(auth0, "getIdTokenClaims").mockResolvedValue({ sub: "user-1" });
        jest.spyOn(auth0, "loginWithPopup").mockResolvedValue(undefined);
        jest.spyOn(auth0, "getTokenSilently").mockResolvedValue(signingToken);
        const { signer } = await splitSigner(javascriptProvider);

        expect(await signer.signAndSendTransaction({ transaction: testnetTransaction } as any)).toEqual({ sentTo: "testnet" });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
            guard_id: "jwt#https://login.auth.near.org/",
            verify_payload: signingToken,
            sign_payload: [1, 2, 3],
            algorithm: "eddsa",
        });
    });

    it("asks the user to approve only a transaction built on the account network", async () => {
        const { signer } = await splitSigner();
        const refusal = new Error(
            "The transaction's block hash is not a block on testnet, the network of accountConnection. Build the transaction against accountConnection.",
            { cause: new Error("DB Not Found Error") },
        );

        await expect(signer.signAndSendTransaction({ transaction: mainnetTransaction } as any)).rejects.toThrow(refusal);
        await expect(signer.requestTransactionSignature({ transaction: mainnetTransaction })).rejects.toThrow(refusal);
        expect(provider.requestTransactionSignature).toHaveBeenCalledTimes(0);
        expect(fetchMock).toHaveBeenCalledTimes(0);
        expect(await signer.requestTransactionSignature({ transaction: testnetTransaction })).toEqual({ userId: "user-1" });
    });

    it("refuses account creation on a separate account connection, before calling the relayer", async () => {
        const { signer } = await splitSigner();

        await expect(signer.createAccount("user.testnet")).rejects.toThrow(
            new Error("createAccount runs on the signing network. On the account network, fund the implicit account instead."),
        );
        expect(fetchMock).toHaveBeenCalledTimes(0);
    });

    it("passes delegate actions to the provider and the relayer on a separate account connection", async () => {
        const { signer } = await splitSigner();

        expect(await signer.requestDelegateActionSignature({ delegateAction: {} })).toEqual({ userId: "user-1" });
        await signer.signAndSendDelegateAction({ receiverId: "receiver.testnet" } as any);
        expect(provider.requestDelegateActionSignature).toHaveBeenLastCalledWith({ receiverId: "receiver.testnet" });
        expect(fetchMock.mock.calls[0][0]).toBe(`${relayerUrl}/sign-delegate-tx`);
    });
});
