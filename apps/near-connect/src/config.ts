import { FAST_AUTH_AUTH0_DEFAULTS, type FastAuthNetwork } from "@shared/core";

export interface Config {
    /** Where the user signs in: the Auth0 tenant itself, or the sandbox broker in front of it. */
    authUrl: string;
    clientId: string;
    /** The Auth0 tenant that issues the tokens, which decides the user's key. */
    issuer: string;
    signingAudience: string;
    mpcContractId: string;
    fastAuthContractId: string;
    relayerUrl: string;
    rpcUrl: string;
    indexerUrl: string;
}

const { mainnet, testnet } = FAST_AUTH_AUTH0_DEFAULTS;

/**
 * Gets the configuration of a network. Testnet signs in through the sandbox, which is open to every dapp. Mainnet signs
 * in on production with the dapp's own Auth0 client, which the dapp sets in `window.nearAuth.clientId`.
 * @param network The network the dapp uses.
 * @returns The configuration.
 */
export const getConfig = async (network: FastAuthNetwork): Promise<Config> => {
    if (network === "testnet") {
        return {
            authUrl: "https://sandbox.auth.near.org",
            clientId: "np8paqIpMWmNbzT4xAvOOapZBjsOpptl",
            issuer: testnet.domain,
            signingAudience: testnet.signingAudience,
            mpcContractId: "v1.signer-prod.testnet",
            fastAuthContractId: "fast-auth.testnet",
            relayerUrl: "https://fast-auth-staging.aws.peersyst.tech/api",
            rpcUrl: "https://test.rpc.fastnear.com",
            indexerUrl: "https://test.api.fastnear.com/v0",
        };
    }

    const clientId = await window.selector.external("nearAuth", "clientId").catch(() => undefined);
    if (typeof clientId !== "string" || !clientId)
        throw new Error("NEAR Auth needs window.nearAuth.clientId set to the dapp's Auth0 client ID");
    return {
        authUrl: `https://${mainnet.domain}`,
        clientId,
        issuer: mainnet.domain,
        signingAudience: mainnet.signingAudience,
        mpcContractId: "v1.signer",
        fastAuthContractId: "fast-auth.near",
        relayerUrl: "https://fast-auth-production.aws.peersyst.tech/api",
        rpcUrl: "https://free.rpc.fastnear.com",
        indexerUrl: "https://api.fastnear.com/v0",
    };
};
