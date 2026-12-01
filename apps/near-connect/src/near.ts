import { PublicKey } from "@near-js/crypto";
import {
    createTransaction,
    DelegateAction,
    encodeDelegateAction,
    type Action,
    type SignedTransaction,
    type Transaction,
} from "@near-js/transactions";
import { TypedError, type AccessKeyViewRaw, type AccountView, type FinalExecutionOutcome } from "@near-js/types";
import { baseDecode, baseEncode } from "@near-js/utils";
import { sha256 } from "@noble/hashes/sha2";

import type { Chain, Signer } from "./config";
import { NearRpc, NetworkError, wait } from "./rpc";
import type { Network } from "./types";

const ED25519_DOMAIN_ID = 1;
const INDEXER_TIMEOUT_MS = 6000;
const INDEXER_ATTEMPTS = 3;
const INDEXER_RETRY_DELAY_MS = 500;
// Keeps the signing JWT, which carries the payload as decimal bytes, under the guard's 7168-byte limit.
const MAX_PAYLOAD_BYTES = 1024;
// About ten minutes on mainnet: room for the approval and the MPC signature, and little for a late replay.
const DELEGATE_ACTION_TTL_BLOCKS = 1000n;

const rpcs = new Map<string, NearRpc>();

/**
 * Builds the guard ID for an Auth0 domain.
 * @param auth0Domain The Auth0 domain.
 * @returns The guard ID.
 */
export const getGuardId = (auth0Domain: string) => `jwt#https://${auth0Domain}/`;

/**
 * Builds the MPC derivation path for a user.
 * @param auth0Domain The Auth0 domain.
 * @param sub The user's Auth0 subject.
 * @returns The derivation path.
 */
export const getDerivationPath = (auth0Domain: string, sub: string) => `${getGuardId(auth0Domain)}#${sub}`;

/**
 * Gets the RPC client of a chain. It never uses the dapp's providers, which could answer key derivation with a key of
 * their choosing.
 * @param chain The chain.
 * @returns The RPC client.
 */
const getRpc = ({ rpcUrls }: Chain): NearRpc => {
    const key = rpcUrls.join(" ");
    let rpc = rpcs.get(key);
    if (!rpc) rpcs.set(key, (rpc = new NearRpc(rpcUrls)));
    return rpc;
};

/**
 * Reads the public key the MPC network derives for a path.
 * @param signer The signer whose MPC contract derives the key.
 * @param path The derivation path.
 * @returns The derived public key.
 */
export const derivePublicKey = async (signer: Signer, path: string): Promise<string> => {
    return await getRpc(signer.chain).viewMethod<string>({
        contractId: signer.mpcContractId,
        methodName: "derived_public_key",
        args: { path, predecessor: signer.fastAuthContractId, domain_id: ED25519_DOMAIN_ID },
    });
};

/**
 * Lists the accounts the indexer associates with a public key.
 * @param chain The chain the accounts are on.
 * @param publicKey The public key.
 * @returns The account IDs.
 */
export const findAccountIds = async ({ fastNearApiBaseUrl }: Chain, publicKey: string): Promise<string[]> => {
    const url = `${fastNearApiBaseUrl}/public_key/${encodeURIComponent(publicKey)}`;

    for (let attempt = 1; attempt <= INDEXER_ATTEMPTS; attempt++) {
        const body = await fetch(url, { signal: AbortSignal.timeout(INDEXER_TIMEOUT_MS) })
            .then((response) => response.json())
            .catch(() => null);
        if (Array.isArray(body?.account_ids)) return body.account_ids;
        if (attempt < INDEXER_ATTEMPTS) await wait(INDEXER_RETRY_DELAY_MS * attempt);
    }

    // Never fall back to [], which would sign in as the implicit account instead of the user's.
    throw new Error("NEAR Auth could not reach the account indexer. Try again in a moment.");
};

/**
 * Computes the implicit account ID of a public key.
 * @param publicKey The public key.
 * @returns The implicit account ID.
 */
export const implicitAccountId = (publicKey: string): string => {
    return Buffer.from(PublicKey.from(publicKey).data).toString("hex");
};

/**
 * Rethrows a failed access key read, explaining it when the signer is an implicit account that nobody has funded yet.
 * An implicit account exists once it receives NEAR. Some nodes answer UNKNOWN_ACCOUNT for a missing account, others
 * report it as a missing key, which only a view_account lookup tells apart.
 * @param rpc The RPC client.
 * @param network The network the account is on.
 * @param signerId The account that signs.
 * @param publicKey The user's derived public key.
 * @param error The error the access key read failed with.
 */
const throwForMissingKey = async (rpc: NearRpc, network: Network, signerId: string, publicKey: string, error: unknown): Promise<never> => {
    const type = error instanceof TypedError ? error.type : undefined;
    const accountMayNotExist = type === "UNKNOWN_ACCOUNT" || type === "AccessKeyDoesNotExist";
    if (!accountMayNotExist || signerId !== implicitAccountId(publicKey)) throw error;

    if (type === "AccessKeyDoesNotExist") {
        // Only a definite UNKNOWN_ACCOUNT counts as unfunded. A failed lookup passes the original error on.
        const exists = await rpc
            .query<AccountView>({ request_type: "view_account", finality: "optimistic", account_id: signerId })
            .then(() => true)
            .catch((reason) => !(reason instanceof TypedError && reason.type === "UNKNOWN_ACCOUNT"));
        if (exists) throw error;
    }

    // The same implicit account can be funded on the other network, so the network is named.
    throw new Error(`NEAR Auth account ${signerId} has no NEAR on ${network} yet. Send ${network} NEAR to it, then try again.`);
};

export interface BuildParams {
    signerId: string;
    publicKey: string;
    receiverId: string;
    actions: Action[];
    // Set for every request of a batch after the first, whose nonce the chain does not show yet.
    nonce?: bigint;
}

/**
 * Refuses a payload too large for the signing token to carry.
 * @param payload The bytes the user would approve.
 */
export const assertSignable = (payload: Uint8Array) => {
    if (payload.length > MAX_PAYLOAD_BYTES) {
        throw new Error(`NEAR Auth can sign up to ${MAX_PAYLOAD_BYTES} bytes. This one is ${payload.length}.`);
    }
};

/**
 * Reads the nonce after the access key's current one.
 * @param rpc The RPC client.
 * @param chain The chain the signer's account is on.
 * @param signerId The account that signs.
 * @param publicKey The user's derived public key.
 * @returns The next nonce.
 */
const nextNonce = async (rpc: NearRpc, chain: Chain, signerId: string, publicKey: string): Promise<bigint> => {
    const accessKey = await rpc
        .query<AccessKeyViewRaw>({
            request_type: "view_access_key",
            // "final" can miss a transaction that just landed, and nonce + 1 would then reuse its nonce.
            finality: "optimistic",
            account_id: signerId,
            public_key: publicKey,
        })
        .catch((error) => throwForMissingKey(rpc, chain.network, signerId, publicKey, error));
    return BigInt(accessKey.nonce) + 1n;
};

/**
 * Builds a transaction on the latest final block.
 * @param chain The chain the signer's account is on.
 * @param params The transaction's fields, with a nonce when it is part of a batch.
 * @returns The transaction.
 */
export const buildTransaction = async (chain: Chain, params: BuildParams): Promise<Transaction> => {
    const rpc = getRpc(chain);
    const block = await rpc.block({ finality: "final" });
    const nonce = params.nonce ?? (await nextNonce(rpc, chain, params.signerId, params.publicKey));

    const transaction = createTransaction(
        params.signerId,
        PublicKey.from(params.publicKey),
        params.receiverId,
        nonce,
        params.actions,
        baseDecode(block.header.hash),
    );
    assertSignable(transaction.encode());
    return transaction;
};

/**
 * Builds a delegate action that a relayer can submit until DELEGATE_ACTION_TTL_BLOCKS past the latest final block.
 * @param chain The chain the signer's account is on.
 * @param params The delegate action's fields, with a nonce when it is part of a batch.
 * @returns The delegate action.
 */
export const buildDelegateAction = async (chain: Chain, params: BuildParams): Promise<DelegateAction> => {
    const rpc = getRpc(chain);
    const block = await rpc.block({ finality: "final" });
    const nonce = params.nonce ?? (await nextNonce(rpc, chain, params.signerId, params.publicKey));

    const delegateAction = new DelegateAction({
        senderId: params.signerId,
        receiverId: params.receiverId,
        actions: params.actions,
        nonce,
        maxBlockHeight: BigInt(block.header.height) + DELEGATE_ACTION_TTL_BLOCKS,
        publicKey: PublicKey.from(params.publicKey),
    });
    assertSignable(encodeDelegateAction(delegateAction));
    return delegateAction;
};

/**
 * Sends a signed transaction and waits for it to execute.
 * @param chain The chain the transaction is for.
 * @param signedTransaction The signed transaction.
 * @returns The transaction's outcome.
 */
export const broadcast = async (chain: Chain, signedTransaction: SignedTransaction): Promise<FinalExecutionOutcome> => {
    const encoded = Buffer.from(signedTransaction.encode()).toString("base64");
    try {
        return await getRpc(chain).sendJsonRpc<FinalExecutionOutcome>("send_tx", {
            signed_tx_base64: encoded,
            wait_until: "EXECUTED_OPTIMISTIC",
        });
    } catch (error) {
        // NEAR Connect runs every call in a fresh executor, so two overlapping calls can build on the same access key nonce.
        if (error instanceof TypedError && error.type === "InvalidNonce") {
            throw new Error("NEAR Auth could not send this transaction because the account's nonce moved first. Try again.");
        }
        if (!(error instanceof NetworkError)) throw error;
        // A dapp that rebuilds this transaction gets a new nonce, so both could execute.
        const hash = baseEncode(sha256(signedTransaction.transaction.encode()));
        throw new Error(
            `NEAR Auth could not confirm transaction ${hash}. It can still execute for about 14 hours, so check its status before sending it again.`,
        );
    }
};
