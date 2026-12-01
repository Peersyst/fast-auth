// Adapted from HOT Labs' near-connect (https://github.com/hot-dao/near-selector), MIT License.
import { PublicKey } from "@near-js/crypto";
import { actionCreators, type Action } from "@near-js/transactions";

import type { ConnectorAction } from "./types";

/**
 * Converts a NEAR Connect action into a NEAR action.
 * @param action The action the dapp sent.
 * @returns The NEAR action.
 */
export const toNearAction = (action: ConnectorAction): Action => {
    switch (action.type) {
        case "CreateAccount":
            return actionCreators.createAccount();
        case "DeployContract": {
            const { code } = action.params;
            return actionCreators.deployContract(code);
        }
        case "FunctionCall": {
            const { methodName, args, gas, deposit } = action.params;
            // NEAR Connect turns argument bytes of `null` into null, which a function call action cannot encode.
            if (args == null) throw new Error("NEAR Auth cannot sign a function call without arguments");
            return actionCreators.functionCall(methodName, args, BigInt(gas), BigInt(deposit));
        }
        case "Transfer": {
            const { deposit } = action.params;
            return actionCreators.transfer(BigInt(deposit));
        }
        case "Stake": {
            const { stake, publicKey } = action.params;
            return actionCreators.stake(BigInt(stake), PublicKey.from(publicKey));
        }
        case "AddKey": {
            const { publicKey, accessKey, gasKeyInfo } = action.params;
            const { permission } = accessKey;
            // Dropping it would add a plain access key where the dapp asked for a gas key.
            if (gasKeyInfo) throw new Error("NEAR Auth cannot add a gas key");
            const key =
                permission === "FullAccess"
                    ? actionCreators.fullAccessKey()
                    : actionCreators.functionCallAccessKey(
                          permission.receiverId,
                          permission.methodNames ?? [],
                          permission.allowance ? BigInt(permission.allowance) : undefined,
                      );
            return actionCreators.addKey(PublicKey.from(publicKey), key);
        }
        case "DeleteKey": {
            const { publicKey } = action.params;
            return actionCreators.deleteKey(PublicKey.from(publicKey));
        }
        case "DeleteAccount": {
            const { beneficiaryId } = action.params;
            return actionCreators.deleteAccount(beneficiaryId);
        }
        default:
            throw new Error(`NEAR Auth cannot sign ${action.type} actions`);
    }
};
