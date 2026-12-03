import { Action, functionCall, Signature, SignedTransaction, Transaction } from "near-api-js/lib/transaction";
import { CreateAccountOptions, CreateSignActionOptions, FastAuthSignerOptions } from "./signer.types";
import { Connection } from "near-api-js";
import { CodeResult } from "near-api-js/lib/providers/provider";
import { ViewFunctionCallOptions } from "@near-js/accounts";
import { PublicKey } from "near-api-js/lib/utils";
import { base_encode } from "near-api-js/lib/utils/serialize";
import { FastAuthSignature } from "../common/signature/signature";
import { FastAuthSignerError } from "./signer.errors";
import { FastAuthSignerErrorCodes } from "./signer.error-codes";
import { Algorithm } from "../common/signature/types";
import { getDomainIdOrFail } from "./utils";
import { getKeyTypeOrFail } from "./utils";
import { GetSignatureRequestResponse, IFastAuthProvider, SignatureRequest } from "@shared/core";

export class FastAuthSigner<P extends IFastAuthProvider = IFastAuthProvider> {
    private path: string | undefined;
    constructor(
        private readonly fastAuthProvider: P,
        private readonly connection: Connection,
        private readonly options: FastAuthSignerOptions,
        private readonly accountConnection: Connection = connection,
    ) {}

    /**
     * Validate the arguments.
     * @param args The arguments to validate.
     */
    private validateArgs(args: any) {
        const isUint8Array = args.byteLength !== undefined && args.byteLength === args.length;
        if (isUint8Array) {
            return;
        }

        if (Array.isArray(args) || typeof args !== "object") {
            throw new FastAuthSignerError(FastAuthSignerErrorCodes.INVALID_ARGUMENTS);
        }
    }

    /**
     * View a function.
     * @param options The options for the view function.
     * @returns The result of the view function.
     */
    private async viewFunction(options: ViewFunctionCallOptions) {
        const { contractId, methodName, args, blockQuery } = options;
        this.validateArgs(args);

        const encodedArgs = Buffer.from(JSON.stringify(args));

        const result = await this.connection.provider.query<CodeResult>({
            request_type: "call_function",
            ...blockQuery,
            account_id: contractId,
            method_name: methodName,
            args_base64: encodedArgs.toString("base64"),
            finality: "final",
        });

        return JSON.parse(Buffer.from(result.result).toString());
    }

    private get signsOnAnotherNetwork(): boolean {
        return this.accountConnection !== this.connection;
    }

    /**
     * Initialize the signer.
     */
    async init() {
        this.path = await this.fastAuthProvider.getPath();
    }

    /**
     * Create a new account.
     * @param accountId The ID of the account to create.
     * @param options The options for the account creation.
     * @returns The action to create the account.
     */
    async createAccount(accountId: string, options?: CreateAccountOptions): Promise<Action> {
        const { gas = 300000000000000n, deposit = 0n, algorithm = "ed25519" } = options ?? {};
        const publicKey = await this.getPublicKey(algorithm);
        return functionCall(
            "create_account",
            {
                new_public_key: publicKey.toString(),
                new_account_id: accountId,
            },
            gas,
            deposit,
        );
    }

    /**
     * Request a signature from the user.
     * @param args The arguments to request a signature.
     * @returns The signed transaction.
     */
    async requestTransactionSignature(...args: Parameters<P["requestTransactionSignature"]>) {
        // The `sign` call publishes the signature on the signing network, where a transaction built there would be valid.
        if (this.signsOnAnotherNetwork) {
            try {
                await this.accountConnection.provider.block({ blockId: base_encode(args[0].transaction.blockHash) });
            } catch (cause) {
                throw new Error(
                    `The transaction's block hash is not a block on ${this.accountConnection.networkId}, the network of accountConnection. Build the transaction against accountConnection.`,
                    { cause },
                );
            }
        }
        // Call the fast auth provider to request a signature.
        return await this.fastAuthProvider.requestTransactionSignature(...args);
    }

    /**
     * Request a delegate action signature from the user.
     * @param args The arguments to request a delegate action signature.
     * @returns The signed delegate action.
     */
    async requestDelegateActionSignature(...args: Parameters<P["requestDelegateActionSignature"]>) {
        // Call the fast auth provider to request a delegate action signature.
        return await this.fastAuthProvider.requestDelegateActionSignature(...args);
    }

    /**
     * Request a NEP-413 message signature from the user.
     * @param args The arguments to request a message signature.
     * @returns The authenticated user.
     */
    async requestMessageSignature(...args: Parameters<NonNullable<P["requestMessageSignature"]>>) {
        if (!this.fastAuthProvider.requestMessageSignature) {
            throw new FastAuthSignerError(FastAuthSignerErrorCodes.UNSUPPORTED_MESSAGE_SIGNATURE);
        }
        return await this.fastAuthProvider.requestMessageSignature(...args);
    }

    /**
     * Get a signature request.
     * @returns The signature request.
     */
    getSignatureRequest(): Promise<GetSignatureRequestResponse> {
        // Retrieve the signature request from the fast auth provider.
        return this.fastAuthProvider.getSignatureRequest();
    }

    /**
     * Sign a message.
     * @param request The request to sign.
     * @param options The options for the sign action.
     * @returns The signed message.
     */
    async createSignAction(request: SignatureRequest, options?: CreateSignActionOptions): Promise<Action> {
        const { gas = 300000000000000n, deposit = 0n } = options ?? {};
        const { guardId, verifyPayload, signPayload, algorithm = "eddsa" } = request;

        return functionCall(
            "sign",
            {
                guard_id: guardId,
                verify_payload: verifyPayload,
                sign_payload: Array.from(signPayload),
                algorithm: algorithm,
            },
            gas,
            deposit,
        );
    }

    /**
     * Sign a message and send it to the network.
     * @param transaction The transaction to sign.
     * @param signature The signature to use.
     * @param algorithm The algorithm to use.
     * @returns The provider result.
     */
    async sendTransaction(transaction: Transaction, signature: FastAuthSignature, algorithm: Algorithm = "ed25519") {
        const sig = signature.recover(algorithm);
        const signedTransaction = new SignedTransaction({
            transaction: transaction,
            signature: new Signature({
                keyType: getKeyTypeOrFail(algorithm),
                data: sig,
            }),
        });

        return await this.accountConnection.provider.sendTransaction(signedTransaction);
    }

    /**
     * Get the public key of the account.
     * @param algorithm The algorithm to use.
     * @returns The public key.
     */
    async getPublicKey(algorithm: Algorithm = "ed25519"): Promise<PublicKey> {
        // Call the fast auth contract with the path
        const publicKey = await this.viewFunction({
            contractId: this.options.mpcContractId,
            methodName: "derived_public_key",
            args: { path: this.path, predecessor: this.options.fastAuthContractId, domain_id: getDomainIdOrFail(algorithm) },
        });

        return publicKey;
    }
}
