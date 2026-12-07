import { ClientCreate, ClientUpdate, ManagementClient } from "auth0";
import { Auth0ManagementConfig } from "../../../../config/auth0.config";
import { DappClient, IAuth0ProvisionerService } from "../../interfaces/i-auth0-provisioner.service";

export class Auth0ManagementService implements IAuth0ProvisionerService {
    private readonly auth0: ManagementClient;

    constructor(
        config: Auth0ManagementConfig,
        private readonly env: string,
    ) {
        this.auth0 = new ManagementClient({ domain: config.domain, clientId: config.m2mClientId, clientSecret: config.m2mClientSecret });
    }

    /**
     * Creates a SPA client with the dApp's fields. Every other setting, the enabled connections included, is the tenant's default.
     * @param client The dApp and the fields synced to Auth0.
     * @returns The new client id.
     */
    async create(client: DappClient): Promise<string> {
        const { data } = await this.auth0.clients.create({
            app_type: "spa",
            token_endpoint_auth_method: "none",
            grant_types: ["authorization_code"],
            oidc_conformant: true,
            // auth0-spa-js only verifies RS256 ID tokens.
            jwt_configuration: { alg: "RS256" },
            ...this.fields(client),
        });
        return data.client_id;
    }

    /**
     * Writes the dApp's fields to its client.
     * @param clientId The client to write.
     * @param client The dApp and the fields synced to Auth0.
     */
    async update(clientId: string, client: DappClient): Promise<void> {
        await this.auth0.clients.update({ client_id: clientId }, this.fields(client));
    }

    /**
     * Maps the dApp's fields and the console's tags to Auth0 client fields.
     * @param client The dApp and the fields synced to Auth0.
     * @returns The client fields.
     */
    private fields(client: DappClient): ClientCreate & ClientUpdate {
        return {
            name: client.name,
            description: client.description,
            logo_uri: client.logoUrl,
            callbacks: client.callbackUrls,
            allowed_logout_urls: client.logoutUrls,
            web_origins: client.webOrigins,
            allowed_origins: client.webOrigins,
            client_metadata: { console_dapp_id: client.dappId, managed_by: `console-${this.env}`, logo_uri: client.logoUrl },
        };
    }
}
