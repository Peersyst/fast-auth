import { SignatureRequest } from "../signer.types";

export type GetSignatureRequestResponse = { signatureRequest: SignatureRequest };

export interface IFastAuthProvider {
    isLoggedIn(): Promise<boolean>;
    requestTransactionSignature(...args: any[]): Promise<unknown>;
    requestDelegateActionSignature(...args: any[]): Promise<unknown>;
    getSignatureRequest(): Promise<GetSignatureRequestResponse>;
    getPath(): Promise<string>;
}
