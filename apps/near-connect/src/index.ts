import type { Account, ConnectorAction, SignedMessage, SignMessageParams } from "@hot-labs/near-connect";
import { KeyType, PublicKey } from "@near-js/crypto";
import { JsonRpcProvider } from "@near-js/providers";
import { createTransaction, Signature, SignedTransaction } from "@near-js/transactions";
import type { AccessKeyView, CodeResult, FinalExecutionOutcome } from "@near-js/types";
import { baseDecode } from "@near-js/utils";
import { encodeSignMessage, type FastAuthNetwork as Network } from "@shared/core";

import { toNearAction } from "./actions";
import { authorize } from "./auth0";
import { getConfig, type Config } from "./config";

interface TransactionRequest {
    receiverId: string;
    actions: ConnectorAction[];
}

/**
 * Decodes a JWT's payload. The token comes straight from Auth0's token endpoint, so its signature is not checked.
 * @param token The JWT.
 * @returns The payload.
 */
const decodeJwt = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64").toString());

/**
 * Reads the account signed in on a network.
 * @param network The network.
 * @returns The account.
 */
const getAccount = async (network: Network): Promise<Account & { publicKey: string }> => {
    const account = await window.selector.storage.get(network);
    if (!account) throw new Error("NEAR Auth is not signed in");
    return JSON.parse(account);
};

/**
 * Has the user approve a payload in Auth0, then has the relayer get the MPC network's signature for it.
 * @param config Where the payload is signed.
 * @param kind What the payload is, which picks Auth0's consent screen.
 * @param payload The bytes to sign.
 * @returns The Ed25519 signature.
 */
const sign = async (config: Config, kind: "transaction" | "nep413", payload: ArrayLike<number>): Promise<Uint8Array> => {
    const signPayload = Array.from(payload);
    const { access_token } = await authorize(config, {
        scope: "openid transaction:sign",
        audience: config.signingAudience,
        [kind]: signPayload.join(","),
    });

    const response = await fetch(`${config.relayerUrl}/relayer/fast-auth/sign-tx`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            guard_id: `jwt#https://${config.issuer}/`,
            verify_payload: access_token,
            sign_payload: signPayload,
            algorithm: "eddsa",
        }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.message ?? `NEAR Auth relayer answered ${response.status}`);

    // The FastAuth contract returns the MPC network's signature, as base64-encoded JSON.
    const value = body.result?.status?.SuccessValue;
    if (!value) throw new Error(`NEAR Auth could not sign: ${JSON.stringify(body.result?.status)}`);
    return Uint8Array.from(JSON.parse(Buffer.from(value, "base64").toString()).signature);
};

/**
 * Builds a transaction, has the user approve it, and sends it once signed.
 * @param network The network.
 * @param request The transaction's receiver and actions.
 * @returns The transaction's outcome.
 */
const signAndSend = async (network: Network, { receiverId, actions }: TransactionRequest): Promise<FinalExecutionOutcome> => {
    const config = await getConfig(network);
    const { accountId, publicKey } = await getAccount(network);
    const rpc = new JsonRpcProvider({ url: config.rpcUrl });

    // Optimistic, so that a transaction sent just before is already counted.
    const accessKey = await rpc.query<AccessKeyView>({
        request_type: "view_access_key",
        finality: "optimistic",
        account_id: accountId,
        public_key: publicKey,
    });
    const block = await rpc.block({ finality: "final" });
    const transaction = createTransaction(
        accountId,
        PublicKey.from(publicKey),
        receiverId,
        BigInt(accessKey.nonce) + 1n,
        actions.map(toNearAction),
        baseDecode(block.header.hash),
    );

    const signature = await sign(config, "transaction", transaction.encode());
    return await rpc.sendTransaction(
        new SignedTransaction({ transaction, signature: new Signature({ keyType: KeyType.ED25519, data: signature }) }),
    );
};

window.selector.ready({
    /**
     * Signs the user in with Auth0 and finds their account.
     * @param params The network.
     * @returns The signed-in account.
     */
    async signIn({ network }: { network: Network }): Promise<Account[]> {
        const config = await getConfig(network);
        const { id_token } = await authorize(config, { scope: "openid", prompt: "login" });
        const { sub } = decodeJwt(id_token);

        const rpc = new JsonRpcProvider({ url: config.rpcUrl });
        const args = { path: `jwt#https://${config.issuer}/#${sub}`, predecessor: config.fastAuthContractId, domain_id: 1 };
        const { result } = await rpc.query<CodeResult>({
            request_type: "call_function",
            finality: "optimistic",
            account_id: config.mpcContractId,
            method_name: "derived_public_key",
            args_base64: Buffer.from(JSON.stringify(args)).toString("base64"),
        });
        const publicKey: string = JSON.parse(Buffer.from(result).toString());

        // The account the indexer lists for the user's key, or else the key's implicit account.
        const { account_ids } = await (await fetch(`${config.indexerUrl}/public_key/${publicKey}`)).json();
        const account = { accountId: account_ids[0] ?? Buffer.from(PublicKey.from(publicKey).data).toString("hex"), publicKey };

        await window.selector.storage.set(network, JSON.stringify(account));
        return [account];
    },

    /**
     * Signs the user out.
     * @param params The network.
     */
    async signOut({ network }: { network: Network }): Promise<void> {
        await window.selector.storage.remove(network);
    },

    /**
     * Gets the account signed in on a network.
     * @param params The network.
     * @returns The account, or none when signed out.
     */
    async getAccounts({ network }: { network: Network }): Promise<Account[]> {
        const account = await window.selector.storage.get(network);
        return account ? [JSON.parse(account)] : [];
    },

    /**
     * Signs a NEP-413 message.
     * @param params The network and the message.
     * @returns The signed message, with a base64 signature.
     */
    async signMessage({ network, message, recipient, nonce }: SignMessageParams & { network: Network }): Promise<SignedMessage> {
        const config = await getConfig(network);
        const account = await getAccount(network);
        const signature = await sign(config, "nep413", encodeSignMessage({ message, recipient, nonce }));
        return { ...account, signature: Buffer.from(signature).toString("base64") };
    },

    /**
     * Signs and sends a transaction.
     * @param params The network and the transaction.
     * @returns The transaction's outcome.
     */
    async signAndSendTransaction({ network, ...request }: TransactionRequest & { network: Network }): Promise<FinalExecutionOutcome> {
        return await signAndSend(network, request);
    },

    /**
     * Signs and sends transactions one after the other.
     * @param params The network and the transactions.
     * @returns The transactions' outcomes.
     */
    async signAndSendTransactions({
        network,
        transactions,
    }: {
        network: Network;
        transactions: TransactionRequest[];
    }): Promise<FinalExecutionOutcome[]> {
        const outcomes: FinalExecutionOutcome[] = [];
        for (const transaction of transactions) outcomes.push(await signAndSend(network, transaction));
        return outcomes;
    },
});
