import { KeyType } from "@near-js/crypto";
import {
    encodeDelegateAction,
    encodeSignedDelegate,
    Signature,
    SignedDelegate,
    SignedTransaction,
    type Transaction,
} from "@near-js/transactions";
import type { FinalExecutionOutcome } from "@near-js/types";
import { encodeSignMessage } from "@shared/core";

import { toNearAction } from "./action";
import { authorize, decodeJwt } from "./auth0";
import { resolveConfig, type Chain, type WalletConfig } from "./config";
import * as near from "./near";
import { relaySignature } from "./relayer";
import type {
    Account,
    MessageParams,
    Network,
    SignAndSendTransactionParams,
    SignAndSendTransactionsParams,
    SignDelegateActionsParams,
    SignedMessage,
    SignInAndSignMessageParams,
    SignInParams,
    SignMessageParams,
    TransactionRequest,
} from "./types";
import { pickAccount } from "./ui";

interface Session {
    // The tenant the user signed in on, which decides their key.
    auth0Domain: string;
    sub: string;
    accountId: string;
    publicKey: string;
}

const SIGN_IN_SCOPE = "openid";
const SIGNING_SCOPE = "openid transaction:sign";
// getAccounts still lists such a session, so the dapp shows the user as connected and only a new sign-in fixes it.
const SIGN_IN_AGAIN = "NEAR Auth was signed in with another login on this dapp. Sign out and sign in again.";

/**
 * Builds the storage key of a network's session.
 * @param network The network.
 * @returns The storage key.
 */
const sessionKey = (network: Network) => `session:${network}`;

/**
 * Loads the stored session of a network. A stored value that is not a session counts as signed out, because getAccounts
 * must not reject.
 * @param network The network.
 * @returns The session, or null when signed out.
 */
const loadSession = async (network: Network): Promise<Session | null> => {
    const raw = await window.selector.storage.get(sessionKey(network));
    if (!raw) return null;
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return null;
    }
    if (typeof value !== "object" || value === null) return null;
    const { auth0Domain, sub, accountId, publicKey } = value as Record<string, unknown>;
    if (typeof auth0Domain !== "string" || typeof sub !== "string" || typeof accountId !== "string" || typeof publicKey !== "string") {
        return null;
    }
    return { auth0Domain, sub, accountId, publicKey };
};

/**
 * Loads the session. It rejects when the session is missing, belongs to another account, or was made on another tenant,
 * whose key the signer cannot sign for.
 * @param config Where the call signs and where its account lives.
 * @param signerId The account the dapp expects, if any.
 * @returns The session.
 */
const requireSession = async ({ chain, signer }: WalletConfig, signerId?: string): Promise<Session> => {
    const session = await loadSession(chain.network);
    if (!session) throw new Error("NEAR Auth is not signed in");
    if (session.auth0Domain !== signer.auth0Domain) throw new Error(SIGN_IN_AGAIN);
    if (signerId && signerId !== session.accountId) throw new Error(`NEAR Auth is not signed in as ${signerId}`);
    return session;
};

/**
 * Finds the account a derived key signs in to, asking the user when the indexer lists more than one.
 * @param chain The chain the account is on.
 * @param publicKey The user's derived public key.
 * @returns The account ID.
 */
const resolveAccountId = async (chain: Chain, publicKey: string): Promise<string> => {
    const accountIds = await near.findAccountIds(chain, publicKey);
    if (accountIds.length === 0) return near.implicitAccountId(publicKey);
    if (accountIds.length === 1) return accountIds[0];
    return await pickAccount(accountIds);
};

/**
 * Signs the user in with Auth0 and resolves their account.
 * @param config Where the user signs in and where their account lives.
 * @param params The sign-in parameters.
 * @returns The new session.
 */
const connectSession = async ({ chain, signer }: WalletConfig, { addFunctionCallKey }: SignInParams): Promise<Session> => {
    if (addFunctionCallKey) throw new Error("NEAR Auth cannot add a function call access key during sign in");

    const tokens = await authorize(signer, {
        scope: SIGN_IN_SCOPE,
        popupBlockedPrompt: { title: "Sign in with NEAR Auth", button: "Continue" },
        prompt: "login",
    });

    const { sub } = decodeJwt<{ sub?: unknown }>(tokens.idToken);
    if (typeof sub !== "string" || sub === "") throw new Error("NEAR Auth returned no subject");
    const publicKey = await near.derivePublicKey(signer, near.getDerivationPath(signer.auth0Domain, sub));
    return { auth0Domain: signer.auth0Domain, sub, accountId: await resolveAccountId(chain, publicKey), publicKey };
};

/**
 * Asks the user to approve a payload in Auth0, then has the relayer get the MPC signature and checks it.
 * @param config Where the payload is signed.
 * @param session The signed-in session.
 * @param kind What the payload is, which picks the Auth0 consent form.
 * @param payload The bytes the user approves.
 * @param popupBlockedPrompt The prompt shown when the browser blocks the popup.
 * @returns The signature, verified against the session's key.
 */
const approveAndSign = async (
    { signer }: WalletConfig,
    session: Session,
    kind: "transaction" | "delegateAction" | "nep413",
    payload: Uint8Array,
    popupBlockedPrompt: { title: string; button: string },
): Promise<Uint8Array> => {
    const encoded = Array.from(payload).join(",");

    const tokens = await authorize(signer, {
        audience: signer.signingAudience,
        scope: SIGNING_SCOPE,
        extraParams: { [kind]: encoded },
        popupBlockedPrompt,
    });

    const { fatxn, sub } = decodeJwt<{ fatxn?: number[]; sub?: string }>(tokens.accessToken);
    if (!Array.isArray(fatxn)) throw new Error("NEAR Auth returned no approved payload");
    if (sub !== session.sub) throw new Error("NEAR Auth approved as a different account. Sign out and sign in again.");
    if (fatxn.join(",") !== encoded) throw new Error("NEAR Auth approved a different request");

    return await relaySignature(signer, tokens.accessToken, fatxn, session.publicKey);
};

/**
 * Wraps the MPC's signature bytes as an Ed25519 NEAR signature.
 * @param data The signature bytes.
 * @returns The signature.
 */
const ed25519 = (data: Uint8Array) => new Signature({ keyType: KeyType.ED25519, data });

/**
 * Asks the user to approve a transaction, has the relayer sign it and broadcasts it.
 * @param config Where the transaction is signed and where it goes.
 * @param session The signed-in session.
 * @param transaction The transaction.
 * @returns The transaction's outcome.
 */
const signAndSend = async (config: WalletConfig, session: Session, transaction: Transaction) => {
    const signature = await approveAndSign(config, session, "transaction", transaction.encode(), {
        title: "Approve this transaction",
        button: "Review in NEAR Auth",
    });
    return await near.broadcast(config.chain, new SignedTransaction({ transaction, signature: ed25519(signature) }));
};

/**
 * Asks the user to approve a NEP-413 message and signs it.
 * @param config Where the message is signed.
 * @param session The signed-in session.
 * @param params The message, its recipient and its 32-byte nonce.
 * @returns The signed message, with a base64 signature.
 */
const signNep413 = async (config: WalletConfig, session: Session, { message, recipient, nonce }: MessageParams): Promise<SignedMessage> => {
    const payload = Uint8Array.from(encodeSignMessage({ message, recipient, nonce: Uint8Array.from(nonce ?? []) }));
    near.assertSignable(payload);

    const signature = await approveAndSign(config, session, "nep413", payload, {
        title: "Sign this message",
        button: "Review in NEAR Auth",
    });
    return { accountId: session.accountId, publicKey: session.publicKey, signature: Buffer.from(signature).toString("base64") };
};

/**
 * Builds the dapp's requests with consecutive nonces, all before the first approval popup.
 * @param session The signed-in session.
 * @param requests The transactions or delegate actions the dapp requested.
 * @param build Builds one request, with the nonce a batch assigns after the first.
 * @returns The built requests.
 */
const buildAll = async <T extends { nonce: bigint }>(
    session: Session,
    requests: TransactionRequest[],
    build: (params: near.BuildParams) => Promise<T>,
): Promise<T[]> => {
    const built: T[] = [];

    // Numbered locally because the access key's nonce only moves once the first one lands.
    let nonce: bigint | undefined;

    for (const { receiverId, actions } of requests) {
        const nearActions = actions.map(toNearAction);
        // Deleting the derived key would lock NEAR Auth out of the account it signs in to.
        if (
            receiverId === session.accountId &&
            nearActions.some(({ deleteKey }) => deleteKey?.publicKey.toString() === session.publicKey)
        ) {
            throw new Error("NEAR Auth cannot delete the key that controls this account");
        }

        const request = await build({ signerId: session.accountId, publicKey: session.publicKey, receiverId, actions: nearActions, nonce });
        nonce = request.nonce + 1n;
        built.push(request);
    }

    return built;
};

const NearAuthWallet = {
    /**
     * Signs the user in.
     * @param params The sign-in parameters.
     * @returns The signed-in account.
     */
    async signIn(params: SignInParams): Promise<Account[]> {
        const config = await resolveConfig(params.network);
        const session = await connectSession(config, params);
        await window.selector.storage.set(sessionKey(config.chain.network), JSON.stringify(session));
        return [{ accountId: session.accountId, publicKey: session.publicKey }];
    },

    /**
     * Signs the user in and signs a NEP-413 message. The session is kept only once the message is signed.
     * @param params The sign-in parameters and the message.
     * @returns The signed-in account with its signed message.
     */
    async signInAndSignMessage({ messageParams, ...params }: SignInAndSignMessageParams) {
        const config = await resolveConfig(params.network);
        const session = await connectSession(config, params);
        const signedMessage = await signNep413(config, session, messageParams);
        await window.selector.storage.set(sessionKey(config.chain.network), JSON.stringify(session));
        return [{ accountId: session.accountId, publicKey: session.publicKey, signedMessage }];
    },

    /**
     * Signs a NEP-413 message.
     * @param params The network, the expected signer and the message.
     * @returns The signed message.
     */
    async signMessage({ network, signerId, ...message }: SignMessageParams): Promise<SignedMessage> {
        const config = await resolveConfig(network);
        return await signNep413(config, await requireSession(config, signerId), message);
    },

    /**
     * Signs delegate actions for the dapp to relay. Every delegate action is built before the first approval popup.
     * @param params The network, the expected signer and the delegate actions.
     * @returns The signed delegate actions, borsh-serialized and base64-encoded.
     */
    async signDelegateActions({ network, signerId, delegateActions }: SignDelegateActionsParams) {
        const config = await resolveConfig(network);
        const session = await requireSession(config, signerId);
        const built = await buildAll(session, delegateActions, (params) => near.buildDelegateAction(config.chain, params));

        const signedDelegateActions: string[] = [];
        for (const delegateAction of built) {
            const signature = await approveAndSign(config, session, "delegateAction", encodeDelegateAction(delegateAction), {
                title: "Approve this delegate action",
                button: "Review in NEAR Auth",
            });
            const signedDelegate = new SignedDelegate({ delegateAction, signature: ed25519(signature) });
            signedDelegateActions.push(Buffer.from(encodeSignedDelegate(signedDelegate)).toString("base64"));
        }
        return { signedDelegateActions };
    },

    /**
     * Signs the user out. NEAR Connect clears the wallet's storage once this resolves.
     */
    async signOut(): Promise<void> {},

    /**
     * Gets the signed-in accounts of a network. It reads storage alone, because NEAR Connect's disconnect() calls it
     * before signOut and stops when it rejects.
     * @param params The network.
     * @returns The signed-in account, or nothing when signed out.
     */
    async getAccounts({ network }: { network: Network }): Promise<Account[]> {
        const session = await loadSession(network);
        if (!session) return [];
        return [{ accountId: session.accountId, publicKey: session.publicKey }];
    },

    /**
     * Signs and broadcasts a transaction.
     * @param params The network, the expected signer and the transaction.
     * @returns The transaction's outcome, which carries a failure on chain in its status.
     */
    async signAndSendTransaction({ receiverId, actions, ...params }: SignAndSendTransactionParams): Promise<FinalExecutionOutcome> {
        const [outcome] = await NearAuthWallet.signAndSendTransactions({ ...params, transactions: [{ receiverId, actions }] });
        return outcome;
    },

    /**
     * Signs and broadcasts a batch of transactions in order, stopping at the first that fails on chain.
     * @param params The network, the expected signer and the transactions.
     * @returns The outcomes of the transactions that ran, the failed one last.
     */
    async signAndSendTransactions({ network, signerId, transactions }: SignAndSendTransactionsParams): Promise<FinalExecutionOutcome[]> {
        const config = await resolveConfig(network);
        const session = await requireSession(config, signerId);
        const built = await buildAll(session, transactions, (params) => near.buildTransaction(config.chain, params));

        const outcomes: FinalExecutionOutcome[] = [];
        try {
            for (const transaction of built) {
                const outcome = await signAndSend(config, session, transaction);
                outcomes.push(outcome);
                // A later transaction may depend on this one. Returned, not thrown, as NEAR Connect's other wallets do.
                if (typeof outcome.status === "object" && outcome.status.Failure) break;
            }
        } catch (error) {
            if (outcomes.length === 0) throw error;
            // Without these, a dapp that retries the whole batch executes them twice.
            const executed = outcomes.map((outcome) => outcome.transaction_outcome.id).join(", ");
            throw new Error(`NEAR Auth executed ${executed} before this error: ${(error as Error).message}`);
        }

        return outcomes;
    },
};

window.selector.ready(NearAuthWallet);
