import { PropsWithChildren, ReactNode } from "react";
import { FastAuthClient, FastAuthClientNetwork, IFastAuthProvider } from "../core";
import { Connection } from "near-api-js";

/**
 * Context value exposed by FastAuthProvider
 */
export interface IFastAuthContext<P extends IFastAuthProvider = IFastAuthProvider> {
    /**
     * The FastAuth client instance. Null until initialized.
     */
    client: FastAuthClient<P> | null;

    /**
     * Whether the client is ready to use
     */
    isReady: boolean;
}

/**
 * Configuration for the auth provider
 */
export type FastAuthProviderConfig<P extends IFastAuthProvider = IFastAuthProvider> = {
    /**
     * The auth provider implementation (e.g., JavascriptProvider, ReactNativeProvider)
     */
    provider: P;

    /**
     * Optional React provider wrapper for the auth provider
     * (e.g., Auth0Provider for react-native-auth0)
     */
    reactProvider?: (children: ReactNode) => ReactNode;
};

/**
 * Props for FastAuthProvider component
 */
export type FastAuthProviderProps<P extends IFastAuthProvider = IFastAuthProvider> = PropsWithChildren<{
    /**
     * Provider configuration
     */
    providerConfig: FastAuthProviderConfig<P>;

    /**
     * NEAR connection to the network that signs. The MPC key is derived here.
     */
    connection: Connection;

    /**
     * The network that signs. Selects the NEAR Auth and MPC contracts.
     */
    network: FastAuthClientNetwork;

    /**
     * Base URL of a relayer on `network`, e.g. `https://relayer.example.com/api/relayer/fast-auth`.
     */
    relayerUrl: string;

    /**
     * NEAR connection to the network the user's account lives on, where signed transactions are sent.
     * Defaults to `connection`.
     */
    accountConnection?: Connection;
}>;
