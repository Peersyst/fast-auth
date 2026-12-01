import { resolveConfig } from "../../src/config";
import { dappSetsClientId } from "../mocks";

const sharedClient = "np8paqIpMWmNbzT4xAvOOapZBjsOpptl";
const noClient = new Error("NEAR Auth needs the dapp to set window.nearAuth.clientId to its Auth0 client ID");

describe("resolveConfig", () => {
    it("reads the client ID from window.nearAuth.clientId on the dapp page", async () => {
        const external = dappSetsClientId("dapp-client");

        await expect(resolveConfig("mainnet")).resolves.toMatchObject({ signer: { clientId: "dapp-client" } });
        expect(external.mock.calls).toEqual([["nearAuth", "clientId"]]);
    });

    it.each([
        ["an empty string", ""],
        ["only whitespace", "  "],
        ["a number", 42],
        ["null", null],
        ["an object", { clientId: "dapp-client" }],
    ])("treats a client ID that is %s as no client", async (_case, clientId) => {
        dappSetsClientId(clientId);
        await expect(resolveConfig("testnet")).resolves.toMatchObject({ signer: { clientId: sharedClient } });

        dappSetsClientId(clientId);
        await expect(resolveConfig("mainnet")).rejects.toThrow(noClient);
    });

    it("treats a dapp page without window.nearAuth, which NEAR Connect reports as a TypeError, as no client", async () => {
        window.selector.external = jest.fn(async () => Promise.reject(new TypeError("Cannot read properties of undefined")));
        await expect(resolveConfig("testnet")).resolves.toMatchObject({ signer: { clientId: sharedClient } });

        window.selector.external = jest.fn(async () => Promise.reject(new TypeError("Cannot read properties of undefined")));
        await expect(resolveConfig("mainnet")).rejects.toThrow(noClient);
    });

    it.each(["testnet", "mainnet"] as const)(
        "refuses on %s, instead of switching tenant, when NEAR Connect does not permit the read",
        async (network) => {
            window.selector.external = jest.fn(async () => Promise.reject("Permission denied"));

            await expect(resolveConfig(network)).rejects.toThrow(
                new Error(
                    "NEAR Auth could not read window.nearAuth.clientId: NEAR Connect's manifest entry for NEAR Auth does not allow reading window.nearAuth",
                ),
            );
        },
    );

    it("refuses, instead of switching tenant, when reading the client ID fails another way", async () => {
        window.selector.external = jest.fn(async () => Promise.reject("Result of external could not be sent to the wallet"));

        await expect(resolveConfig("testnet")).rejects.toThrow(
            new Error("NEAR Auth could not read window.nearAuth.clientId: Result of external could not be sent to the wallet"),
        );
    });

    it("refuses after 5 seconds when the page never answers, instead of switching tenant", async () => {
        jest.useFakeTimers();
        try {
            window.selector.external = jest.fn(() => new Promise<never>(() => {}));
            const resolved = resolveConfig("testnet");
            let settled = false;
            resolved.then(
                () => (settled = true),
                () => (settled = true),
            );

            await jest.advanceTimersByTimeAsync(4_999);
            expect(settled).toBe(false);

            await jest.advanceTimersByTimeAsync(1);
            await expect(resolved).rejects.toThrow(
                new Error("NEAR Auth could not read window.nearAuth.clientId: the page did not answer in time"),
            );
        } finally {
            jest.useRealTimers();
        }
    });

    it("refuses a network it does not serve", async () => {
        dappSetsClientId("dapp-client");

        await expect(resolveConfig("constructor" as never)).rejects.toThrow("NEAR Auth is not available on constructor");
    });
});
