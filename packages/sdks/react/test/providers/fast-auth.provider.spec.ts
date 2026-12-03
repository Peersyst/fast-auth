/* @jest-environment jsdom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Connection } from "near-api-js";
import { FastAuthProvider } from "../../src/providers/fast-auth.provider";
import { FastAuthClient } from "../../src/core/client/client";

jest.mock("../../src/core/client/client");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("FastAuthProvider", () => {
    it("builds its client with relayerUrl and accountConnection", async () => {
        const provider = {} as any;
        const mainnet = { networkId: "mainnet" } as Connection;
        const testnet = { networkId: "testnet" } as Connection;

        await act(async () => {
            createRoot(document.createElement("div")).render(
                createElement(FastAuthProvider, {
                    providerConfig: { provider },
                    connection: mainnet,
                    network: "mainnet",
                    relayerUrl: "https://relayer.example/api/relayer/fast-auth",
                    accountConnection: testnet,
                }),
            );
        });

        expect(FastAuthClient).toHaveBeenCalledWith(provider, mainnet, "mainnet", "https://relayer.example/api/relayer/fast-auth", testnet);
    });
});
