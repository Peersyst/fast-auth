import { resolveConfig } from "../../src/config";
import type { Network } from "../../src/types";

/**
 * Makes NEAR Connect answer the executor's read of window.nearAuth.clientId on the dapp page.
 * @param clientId What the read resolves to, or undefined for a dapp that sets none.
 * @returns The stub, which records each read.
 */
export const dappSetsClientId = (clientId: unknown) => {
    const external = jest.fn(async (_entity: string, _key: string): Promise<unknown> => clientId);
    window.selector.external = external;
    return external;
};

/**
 * Resolves a wallet call's configuration for a dapp page.
 * @param network The network the dapp asks for.
 * @param clientId The client ID the dapp sets, if any.
 * @returns The chain and the signer.
 */
export const resolveFor = async (network: Network, clientId?: string) => {
    dappSetsClientId(clientId);
    return await resolveConfig(network);
};
