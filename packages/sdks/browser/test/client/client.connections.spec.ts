import { Connection, KeyPair } from "near-api-js";
import { createTransaction } from "near-api-js/lib/transaction";
import { base_encode } from "near-api-js/lib/utils/serialize";
import { FastAuthClient } from "../../src/client/client";
import { FastAuthSignature } from "../../src/common/signature/signature";
import { FastAuthProviderMock } from "../mocks";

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
    const options = { mpcContractId: "v1.signer", fastAuthContractId: "fast-auth.near" };
    const provider = new FastAuthProviderMock() as InstanceType<typeof FastAuthProviderMock> & { requestMessageSignature: jest.Mock };
    const publicKey = KeyPair.fromRandom("ed25519").getPublicKey();
    const testnetTransaction = createTransaction("user.testnet", publicKey, "receiver.testnet", 1, [], testnetBlockHash);
    const mainnetTransaction = createTransaction("user.testnet", publicKey, "receiver.testnet", 1, [], mainnetBlockHash);
    const signature = new FastAuthSignature({ signature: new Array(64).fill(7) } as any);
    const splitSigner = async () => {
        const mainnet = stubConnection("mainnet", mainnetBlockHash);
        const testnet = stubConnection("testnet", testnetBlockHash);
        const signer = await new FastAuthClient(provider, mainnet.connection, options, testnet.connection).getSigner();
        return { mainnet, testnet, signer };
    };

    beforeEach(() => {
        jest.clearAllMocks();
        provider.isLoggedIn.mockResolvedValue(true);
        provider.getPath.mockResolvedValue("jwt#https://login.auth.near.org/#user-1");
        provider.requestTransactionSignature.mockResolvedValue({ userId: "user-1" });
        provider.requestDelegateActionSignature.mockResolvedValue({ userId: "user-1" });
        provider.requestMessageSignature = jest.fn().mockResolvedValue({ userId: "user-1" });
    });

    it("on one connection, sends there and passes every request to the provider", async () => {
        const testnet = stubConnection("testnet", testnetBlockHash);
        const signer = await new FastAuthClient(provider, testnet.connection, options).getSigner();

        expect(await signer.sendTransaction(testnetTransaction, signature)).toEqual({ sentTo: "testnet" });
        expect(await signer.requestTransactionSignature({ transaction: mainnetTransaction })).toEqual({ userId: "user-1" });
        expect(await signer.requestDelegateActionSignature({ delegateAction: {} })).toEqual({ userId: "user-1" });
        expect(await signer.requestMessageSignature({ message: "hi" })).toEqual({ userId: "user-1" });
    });

    it("derives the key on the signing connection and sends on the account connection", async () => {
        const { mainnet, testnet, signer } = await splitSigner();

        expect(await signer.getPublicKey()).toBe("ed25519:key-from-mainnet");
        expect(await signer.sendTransaction(testnetTransaction, signature)).toEqual({ sentTo: "testnet" });
        const sent = testnet.provider.sendTransaction.mock.calls[0][0];
        expect(sent.transaction).toBe(testnetTransaction);
        expect(Buffer.from(sent.signature.data)).toEqual(Buffer.alloc(64, 7));
        expect(mainnet.provider.sendTransaction).toHaveBeenCalledTimes(0);
    });

    it("asks the user to approve only a transaction built on the account network", async () => {
        const { signer } = await splitSigner();

        await expect(signer.requestTransactionSignature({ transaction: mainnetTransaction })).rejects.toThrow(
            new Error(
                "The transaction's block hash is not a block on testnet, the network of accountConnection. Build the transaction against accountConnection.",
                { cause: new Error("DB Not Found Error") },
            ),
        );
        expect(provider.requestTransactionSignature).toHaveBeenCalledTimes(0);
        expect(await signer.requestTransactionSignature({ transaction: testnetTransaction })).toEqual({ userId: "user-1" });
    });

    it("passes NEP-413 messages to the provider on a separate account connection", async () => {
        const { signer } = await splitSigner();

        expect(await signer.requestMessageSignature({ message: "hi" })).toEqual({ userId: "user-1" });
        expect(provider.requestMessageSignature).toHaveBeenCalledWith({ message: "hi" });
    });

    it("passes delegate actions to the provider on a separate account connection", async () => {
        const { signer } = await splitSigner();

        expect(await signer.requestDelegateActionSignature({ delegateAction: {} })).toEqual({ userId: "user-1" });
        expect(provider.requestDelegateActionSignature).toHaveBeenCalledWith({ delegateAction: {} });
    });
});
