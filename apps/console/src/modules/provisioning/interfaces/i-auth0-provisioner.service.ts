import { SyncedFields } from "@shared/modules/dapp";

/** The synced fields of a dApp's Auth0 client, with the dApp it is tagged with. */
export type DappClient = SyncedFields & { dappId: string };

export interface IAuth0ProvisionerService {
    /** Can create the client even when it throws. Copies the template's connections and user grants to it. */
    create(client: DappClient): Promise<string>;
    /** Writes the dApp's fields, resyncs the template's connections and creates the template's user grants the client lacks. */
    update(clientId: string, client: DappClient): Promise<void>;
}

export type ProvisioningErrorKind = "rejected" | "failed";

export class ProvisioningError extends Error {
    constructor(
        readonly kind: ProvisioningErrorKind,
        message: string,
    ) {
        super(message);
        this.name = "ProvisioningError";
    }
}
