import type { ConnectorAction } from "@hot-labs/near-connect";
import { PublicKey } from "@near-js/crypto";
import { actionCreators, type Action } from "@near-js/transactions";

/**
 * Converts an action NEAR Connect sends into a NEAR action.
 * @param action The action.
 * @returns The NEAR action.
 */
export const toNearAction = (action: ConnectorAction): Action => {
    switch (action.type) {
        case "CreateAccount":
            return actionCreators.createAccount();
        case "DeployContract":
            return actionCreators.deployContract(action.params.code);
        case "FunctionCall": {
            const { methodName, args, gas, deposit } = action.params;
            return actionCreators.functionCall(methodName, args, BigInt(gas), BigInt(deposit));
        }
        case "Transfer":
            return actionCreators.transfer(BigInt(action.params.deposit));
        case "Stake":
            return actionCreators.stake(BigInt(action.params.stake), PublicKey.from(action.params.publicKey));
        case "AddKey": {
            const { publicKey, accessKey } = action.params;
            const { permission } = accessKey;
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
        case "DeleteKey":
            return actionCreators.deleteKey(PublicKey.from(action.params.publicKey));
        case "DeleteAccount":
            return actionCreators.deleteAccount(action.params.beneficiaryId);
        default:
            throw new Error(`NEAR Auth does not support ${action.type} actions`);
    }
};
