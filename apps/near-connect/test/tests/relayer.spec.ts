import { KeyPairEd25519 } from "@near-js/crypto";
import { sha256 } from "@noble/hashes/sha2";

import { relaySignature } from "../../src/relayer";
import type { Signer } from "../../src/config";
import { json, mockFetch, resolveFor, stubFetch } from "../mocks";

const keyPair = KeyPairEd25519.fromRandom();
const publicKey = keyPair.getPublicKey().toString();
const payload = [1, 2, 3];
const signature = Array.from(keyPair.sign(sha256(Uint8Array.from(payload))).signature);
const signatureValue = Buffer.from(JSON.stringify({ scheme: "Ed25519", signature })).toString("base64");

let testnet: Signer;
let mainnet: Signer;

beforeAll(async () => {
    testnet = (await resolveFor("testnet")).signer;
    mainnet = (await resolveFor("mainnet", "client-1")).signer;
});

describe("relaySignature", () => {
    it("relays through the testnet tenant's relayer and reads the signature from the outcome's status", async () => {
        const calls = mockFetch(() => json({ result: { status: { SuccessValue: signatureValue }, receipts_outcome: [] } }));

        await expect(relaySignature(testnet, "token", payload, publicKey)).resolves.toEqual(Uint8Array.from(signature));
        expect(calls).toEqual([
            {
                url: "https://fast-auth-staging.aws.peersyst.tech/api/relayer/fast-auth/sign-tx",
                body: {
                    guard_id: "jwt#https://login.testnet.fast-auth.com/",
                    verify_payload: "token",
                    sign_payload: payload,
                    algorithm: "eddsa",
                },
            },
        ]);
    });

    it("relays through the mainnet tenant's relayer and reads the signature from a receipt's outcome", async () => {
        const calls = mockFetch(() =>
            json({
                result: {
                    status: { SuccessValue: "" },
                    receipts_outcome: [
                        { outcome: { status: { SuccessValue: "" } } },
                        { outcome: { status: { SuccessValue: signatureValue } } },
                    ],
                },
            }),
        );

        await expect(relaySignature(mainnet, "token", payload, publicKey)).resolves.toEqual(Uint8Array.from(signature));
        expect(calls).toEqual([
            {
                url: "https://fast-auth-production.aws.peersyst.tech/api/relayer/fast-auth/sign-tx",
                body: {
                    guard_id: "jwt#https://login.auth.near.org/",
                    verify_payload: "token",
                    sign_payload: payload,
                    algorithm: "eddsa",
                },
            },
        ]);
    });

    it("reports a token the guard rejected on chain", async () => {
        mockFetch(() => json({ result: { status: { SuccessValue: "" }, receipts_outcome: [] } }));

        await expect(relaySignature(testnet, "token", payload, publicKey)).rejects.toThrow(
            "NEAR Auth could not verify the approval on chain",
        );
    });

    it.each([
        ["timed out", "TimeoutError", "NEAR Auth relayer timed out"],
        ["cannot be reached", "TypeError", "NEAR Auth relayer is unreachable"],
    ])("says the relayer %s", async (_case, name, message) => {
        stubFetch(async () => {
            throw Object.assign(new Error("fetch failed"), { name });
        });

        await expect(relaySignature(testnet, "token", payload, publicKey)).rejects.toThrow(new Error(message));
    });

    it("reports a sign transaction that failed on chain", async () => {
        const failure = {
            ActionError: { index: 0, kind: { FunctionCallError: { ExecutionError: "Smart contract panicked: Invalid sub" } } },
        };
        mockFetch(() => json({ result: { status: { Failure: failure }, receipts_outcome: [] } }));

        await expect(relaySignature(testnet, "token", payload, publicKey)).rejects.toThrow(
            new Error(`NEAR Auth signing failed on chain: ${JSON.stringify(failure)}`),
        );
    });

    it("reports an outcome that carries no signature", async () => {
        const notASignature = Buffer.from(JSON.stringify({ scheme: "Ed25519", signature: [1, 2, 3] })).toString("base64");
        mockFetch(() => json({ result: { status: { SuccessValue: notASignature }, receipts_outcome: [] } }));

        await expect(relaySignature(testnet, "token", payload, publicKey)).rejects.toThrow(
            new Error("NEAR Auth MPC did not return a signature"),
        );
    });

    it("surfaces the relayer's rejection", async () => {
        mockFetch(() => json({ message: "Invalid Auth0 JWT signature." }, 401));

        await expect(relaySignature(mainnet, "token", payload, publicKey)).rejects.toThrow("Invalid Auth0 JWT signature.");
    });

    it("rejects a signature from another key", async () => {
        const other = Array.from(KeyPairEd25519.fromRandom().sign(sha256(Uint8Array.from(payload))).signature);
        const otherValue = Buffer.from(JSON.stringify({ scheme: "Ed25519", signature: other })).toString("base64");
        mockFetch(() => json({ result: { status: { SuccessValue: otherValue }, receipts_outcome: [] } }));

        await expect(relaySignature(mainnet, "token", payload, publicKey)).rejects.toThrow(
            "NEAR Auth relayer returned a signature that does not match your key",
        );
    });
});
