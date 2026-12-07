import { SyncedFields } from "@shared/modules/dapp";

/** The synced fields of a dApp's Auth0 client, with the dApp it is tagged with. */
export type DappClient = SyncedFields & { dappId: string };

export interface IAuth0ProvisionerService {
    /** Creates the dApp's client and returns its id. Can create the client even when it throws. */
    create(client: DappClient): Promise<string>;
    /** Writes the dApp's fields to its client. */
    update(clientId: string, client: DappClient): Promise<void>;
}
