import { PublicKey } from "@near-js/crypto";
import type { FinalExecutionOutcome } from "@near-js/types";
import { sha256 } from "@noble/hashes/sha2";

import type { Signer } from "./config";
import { getGuardId } from "./near";

// The relayer answers only once the MPC network has signed on chain.
const RELAYER_TIMEOUT_MS = 180_000;

/**
 * Sends a signing request to the signer's relayer.
 * @param signer The signer.
 * @param accessToken The Auth0 access token.
 * @param approvedPayload The payload the user approved.
 * @returns The sign transaction's outcome, if the relayer returned one.
 */
const relay = async (signer: Signer, accessToken: string, approvedPayload: number[]): Promise<FinalExecutionOutcome | undefined> => {
    const response = await fetch(`${signer.relayerUrl}/relayer/fast-auth/sign-tx`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            guard_id: getGuardId(signer.auth0Domain),
            verify_payload: accessToken,
            sign_payload: approvedPayload,
            algorithm: "eddsa",
        }),
        signal: AbortSignal.timeout(RELAYER_TIMEOUT_MS),
    }).catch((error) => {
        throw new Error(error.name === "TimeoutError" ? "NEAR Auth relayer timed out" : "NEAR Auth relayer is unreachable");
    });

    const reply = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(reply?.message || `NEAR Auth relayer rejected the request (${response.status})`);
    return reply?.result;
};

/**
 * Decodes an MPC signature from a transaction's return value.
 * @param successValue The base64 return value.
 * @returns The signature, or undefined when the value is not one.
 */
const decodeSignature = (successValue: string): number[] | undefined => {
    try {
        const signature = JSON.parse(Buffer.from(successValue, "base64").toString())?.signature;
        return Array.isArray(signature) && signature.length === 64 ? signature : undefined;
    } catch {
        return undefined;
    }
};

/**
 * Finds the MPC signature in a sign transaction's outcome.
 * The MPC callback's receipt carries the signature even when the transaction's own result does not.
 * @param outcome The transaction's outcome.
 * @returns The signature, if there is one.
 */
const findSignature = (outcome: FinalExecutionOutcome): number[] | undefined => {
    for (const status of [outcome.status, ...(outcome.receipts_outcome ?? []).map((receipt) => receipt.outcome.status)]) {
        const signature = typeof status === "object" && status.SuccessValue ? decodeSignature(status.SuccessValue) : undefined;
        if (signature) return signature;
    }
    return undefined;
};

/**
 * Gets the MPC signature for an approved payload and verifies it.
 * @param signer The signer.
 * @param accessToken The Auth0 access token.
 * @param approvedPayload The payload the user approved.
 * @param publicKey The user's derived public key.
 * @returns The verified signature.
 */
export const relaySignature = async (
    signer: Signer,
    accessToken: string,
    approvedPayload: number[],
    publicKey: string,
): Promise<Uint8Array> => {
    const outcome = await relay(signer, accessToken, approvedPayload);
    const status = outcome?.status;
    if (typeof status === "object" && status.Failure)
        throw new Error(`NEAR Auth signing failed on chain: ${JSON.stringify(status.Failure)}`);

    const signature = outcome && findSignature(outcome);
    if (!signature) {
        // The contract refunds the deposit and returns nothing when the guard rejects the token (fa on_verify_sign_callback).
        if (typeof status === "object" && status.SuccessValue === "") throw new Error("NEAR Auth could not verify the approval on chain");
        throw new Error("NEAR Auth MPC did not return a signature");
    }

    const bytes = Uint8Array.from(signature);
    if (!PublicKey.from(publicKey).verify(sha256(Uint8Array.from(approvedPayload)), bytes)) {
        throw new Error("NEAR Auth relayer returned a signature that does not match your key");
    }
    return bytes;
};
