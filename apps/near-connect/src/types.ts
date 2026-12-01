import type { ConnectorAction } from "@hot-labs/near-connect";
import type { FastAuthNetwork } from "@shared/core";

export type { Account, ConnectorAction, SignedMessage } from "@hot-labs/near-connect";

export type Network = FastAuthNetwork;

export interface SignInParams {
    network: Network;
    addFunctionCallKey?: unknown;
}

export interface TransactionRequest {
    receiverId: string;
    actions: ConnectorAction[];
}

export interface SignAndSendTransactionParams extends TransactionRequest {
    network: Network;
    signerId?: string;
}

export interface SignAndSendTransactionsParams {
    network: Network;
    signerId?: string;
    transactions: TransactionRequest[];
}

export interface MessageParams {
    message: string;
    recipient: string;
    nonce: Uint8Array;
}

export interface SignMessageParams extends MessageParams {
    network: Network;
    signerId?: string;
}

export interface SignInAndSignMessageParams extends SignInParams {
    messageParams: MessageParams;
}

export interface SignDelegateActionsParams {
    network: Network;
    signerId?: string;
    delegateActions: TransactionRequest[];
}
