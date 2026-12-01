import { FAST_AUTH_AUTH0_DEFAULTS } from "@shared/core";

import type { Network } from "./types";

// Where an account lives and its transactions go.
export interface Chain {
    network: Network;
    fastNearApiBaseUrl: string;
    rpcUrls: string[];
}

// Where the user signs in and the MPC network signs. The Auth0 tenant issues the tokens, so it decides the user's key and
// the on-chain guard. The FastAuth contract signs any payload without looking at its network, so a signer on one chain
// can sign transactions for accounts on the other.
export interface Signer {
    auth0Domain: string;
    // Where the authorize and token calls go: the tenant itself, or the sandbox broker that signs any dapp in on it.
    authUrl: string;
    clientId: string;
    // Whether clientId is the dapp's own Auth0 client, rather than the sandbox client every dapp signs in through.
    dappClient: boolean;
    signingAudience: string;
    mpcContractId: string;
    fastAuthContractId: string;
    relayerUrl: string;
    // The chain the contracts are on, where the key is derived and the relayer's sign transaction lands.
    chain: Chain;
}

export interface WalletConfig {
    chain: Chain;
    signer: Signer;
}

const MAINNET: Chain = {
    network: "mainnet",
    fastNearApiBaseUrl: "https://api.fastnear.com/v0",
    rpcUrls: ["https://free.rpc.fastnear.com", "https://rpc.mainnet.near.org"],
};

const TESTNET: Chain = {
    network: "testnet",
    fastNearApiBaseUrl: "https://test.api.fastnear.com/v0",
    rpcUrls: ["https://test.rpc.fastnear.com", "https://rpc.testnet.near.org"],
};

/**
 * Builds the production signer for a dapp's own Auth0 client on the production tenant.
 * @param clientId The dapp's Auth0 client ID.
 * @returns The signer.
 */
const productionSigner = (clientId: string): Signer => ({
    auth0Domain: FAST_AUTH_AUTH0_DEFAULTS.mainnet.domain,
    authUrl: `https://${FAST_AUTH_AUTH0_DEFAULTS.mainnet.domain}`,
    clientId,
    dappClient: true,
    signingAudience: FAST_AUTH_AUTH0_DEFAULTS.mainnet.signingAudience,
    mpcContractId: "v1.signer",
    fastAuthContractId: "fast-auth.near",
    relayerUrl: "https://fast-auth-production.aws.peersyst.tech/api",
    chain: MAINNET,
});

// Set by `NEAR_AUTH_TESTNET_AUTH_URL` at build time, to sign in through a local broker.
declare const __NEAR_AUTH_TESTNET_AUTH_URL__: string | null;

// The sandbox tenant. A dapp without its own client signs in through the broker with the tenant's shared examples client.
const SANDBOX_SIGNER: Signer = {
    auth0Domain: FAST_AUTH_AUTH0_DEFAULTS.testnet.domain,
    authUrl: __NEAR_AUTH_TESTNET_AUTH_URL__ ?? "https://sandbox.auth.near.org",
    clientId: "np8paqIpMWmNbzT4xAvOOapZBjsOpptl",
    dappClient: false,
    signingAudience: FAST_AUTH_AUTH0_DEFAULTS.testnet.signingAudience,
    mpcContractId: "v1.signer-prod.testnet",
    fastAuthContractId: "fast-auth.testnet",
    relayerUrl: "https://fast-auth-staging.aws.peersyst.tech/api",
    chain: TESTNET,
};

const CLIENT_ID_TIMEOUT_MS = 5_000;

/**
 * Reads the Auth0 client ID the dapp sets in window.nearAuth.clientId, through NEAR Connect's external channel.
 * Only a dapp that sets no client counts as having none. A read NEAR Connect refuses or never answers throws, because
 * falling back would sign the user in through another tenant, with another account.
 * @returns The client ID, or undefined when the dapp sets none.
 */
const readDappClientId = async (): Promise<string | undefined> => {
    const read = window.selector.external("nearAuth", "clientId");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("the page did not answer in time")), CLIENT_ID_TIMEOUT_MS);
    });
    try {
        const value = await Promise.race([read, timeout]);
        return typeof value === "string" && value.trim() !== "" ? value : undefined;
    } catch (error) {
        // NEAR Connect reads window.nearAuth.clientId, which throws a TypeError when the dapp sets no window.nearAuth.
        if (error instanceof TypeError || (error as Error)?.name === "TypeError") return undefined;
        const reason =
            error === "Permission denied"
                ? "NEAR Connect's manifest entry for NEAR Auth does not allow reading window.nearAuth"
                : error instanceof Error
                  ? error.message
                  : String(error);
        throw new Error(`NEAR Auth could not read window.nearAuth.clientId: ${reason}`);
    } finally {
        clearTimeout(timer);
    }
};

/**
 * Resolves where a wallet call signs and where its account lives. A dapp's own client signs on the production tenant
 * and mainnet whatever the network, so its users get the same implicit account ID on both.
 * @param network The network the dapp asks for.
 * @returns The chain and the signer.
 */
export const resolveConfig = async (network: Network): Promise<WalletConfig> => {
    if (network !== "mainnet" && network !== "testnet") throw new Error(`NEAR Auth is not available on ${network}`);
    const chain = network === "mainnet" ? MAINNET : TESTNET;

    const clientId = await readDappClientId();
    if (clientId) return { chain, signer: productionSigner(clientId) };
    if (network === "testnet") return { chain, signer: SANDBOX_SIGNER };
    throw new Error("NEAR Auth needs the dapp to set window.nearAuth.clientId to its Auth0 client ID");
};
