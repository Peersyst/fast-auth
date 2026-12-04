import { PublicKey } from "@near-js/crypto";
import { createTransaction } from "@near-js/transactions";
import { baseEncode } from "@near-js/utils";
import { sha256 } from "@noble/hashes/sha2";

import { toNearAction } from "../../src/action";
import type { ConnectorAction } from "../../src/types";

describe("toNearAction", () => {
    const key = "ed25519:22skMptHjFWNyuEWY22ftn2AbLPSYpmYwGJRGwpNHbTV";

    /**
     * Encodes a transaction that carries the converted actions.
     * @param actions The actions as a dapp sends them.
     * @returns The transaction's borsh bytes.
     */
    const encode = (actions: ConnectorAction[]) =>
        createTransaction("test.near", PublicKey.from(key), "123", 1, actions.map(toNearAction), new Uint8Array(32)).encode();

    it("converts every supported action into the bytes nearcore expects", () => {
        // The actions of nearcore's test_serialize_transaction vector, as a dapp sends them.
        const bytes = encode([
            { type: "CreateAccount" },
            { type: "DeployContract", params: { code: Uint8Array.of(1, 2, 3) } },
            { type: "FunctionCall", params: { methodName: "qqq", args: Uint8Array.of(1, 2, 3), gas: "1000", deposit: "1000000" } },
            { type: "Transfer", params: { deposit: "123" } },
            { type: "Stake", params: { stake: "1000000", publicKey: key } },
            { type: "AddKey", params: { publicKey: key, accessKey: { permission: { receiverId: "zzz", methodNames: ["www"] } } } },
            { type: "DeleteKey", params: { publicKey: key } },
            { type: "DeleteAccount", params: { beneficiaryId: "123" } },
        ]);

        expect(baseEncode(sha256(bytes))).toBe("4GXvjMFN6wSxnU9jEVT8HbXP5Yk6yELX9faRSKp6n9fX");
    });

    it("adds a full access key", () => {
        const bytes = encode([{ type: "AddKey", params: { publicKey: key, accessKey: { permission: "FullAccess" } } }]);

        // The access key ends the transaction: a zero u64 nonce, then permission 1, which is full access.
        expect(Array.from(bytes.slice(-9))).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1]);
    });

    it("caps a function call key at the allowance the dapp gives", () => {
        const permission = { receiverId: "zzz", methodNames: [], allowance: "5" };
        const bytes = encode([{ type: "AddKey", params: { publicKey: key, accessKey: { permission } } }]);

        // Permission 0 is a function call key. Its allowance is Some(5) as a u128, then the receiver and no method names.
        expect(Array.from(bytes.slice(-29))).toEqual([0, 1, 5, ...Array(15).fill(0), 3, 0, 0, 0, 122, 122, 122, 0, 0, 0, 0]);
    });

    it.each([
        ["full access", "FullAccess" as const],
        ["function call", { receiverId: "zzz", methodNames: ["www"] }],
    ])("refuses to add a %s gas key, as NEAR Connect sends it, instead of adding a plain access key", (_kind, permission) => {
        const params = { publicKey: key, accessKey: { permission }, gasKeyInfo: { balance: "0", numNonces: 4 } };

        expect(() => toNearAction({ type: "AddKey", params })).toThrow("NEAR Auth cannot add a gas key");
    });

    it.each([null, undefined])("refuses a function call whose arguments are %s", (args) => {
        const action = { type: "FunctionCall", params: { methodName: "m", args, gas: "1", deposit: "0" } } as unknown as ConnectorAction;

        expect(() => toNearAction(action)).toThrow(new Error("NEAR Auth cannot sign a function call without arguments"));
    });

    it("refuses an action it cannot sign", () => {
        expect(() => toNearAction({ type: "UseGlobalContract", params: { contractIdentifier: { accountId: "global.near" } } })).toThrow(
            "NEAR Auth cannot sign UseGlobalContract actions",
        );
    });
});
