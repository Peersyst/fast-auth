import { Test } from "@nestjs/testing";
import { ManagementClient } from "auth0";
import { Auth0ProvisionerName } from "../../../../../src/config/auth0.config";
import { DappClient, IAuth0ProvisionerService } from "../../../../../src/modules/provisioning/interfaces/i-auth0-provisioner.service";
import { ProvisioningModule } from "../../../../../src/modules/provisioning/provisioning.module";
import { AUTH0_PROVISIONER } from "../../../../../src/modules/provisioning/provisioning.tokens";
import { ClientsMock } from "../../../../mocks/auth0/clients.mock";
import { configStubModule, createConfigServiceMock, testConfig } from "../../../../mocks/config/config.mock";

jest.mock("auth0", () => ({ ...jest.requireActual("auth0"), ManagementClient: jest.fn() }));

describe("Auth0ManagementService", () => {
    const input: DappClient = {
        dappId: "6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b",
        name: "Acme",
        description: "Acme wallet",
        logoUrl: "https://acme.example/logo.png",
        callbackUrls: ["https://acme.example/callback"],
        logoutUrls: ["https://acme.example"],
        webOrigins: ["https://acme.example"],
    };

    const fields = {
        name: "Acme",
        description: "Acme wallet",
        logo_uri: "https://acme.example/logo.png",
        callbacks: ["https://acme.example/callback"],
        allowed_logout_urls: ["https://acme.example"],
        web_origins: ["https://acme.example"],
        allowed_origins: ["https://acme.example"],
        client_metadata: { console_dapp_id: input.dappId, managed_by: "console-test", logo_uri: "https://acme.example/logo.png" },
    };

    const clients = new ClientsMock();
    let provisioner: IAuth0ProvisionerService;

    beforeEach(async () => {
        clients.clearMocks();
        (ManagementClient as unknown as jest.Mock).mockImplementation(() => ({ clients }));
        const { auth0 } = testConfig();
        const configService = createConfigServiceMock({
            auth0: {
                ...auth0,
                provisioner: Auth0ProvisionerName.MANAGEMENT,
                management: {
                    domain: "tenant.eu.auth0.com",
                    m2mClientId: "m2m-id",
                    m2mClientSecret: "m2m-secret",
                },
            },
        });
        const module = await Test.createTestingModule({ imports: [configStubModule(configService), ProvisioningModule] }).compile();
        provisioner = module.get(AUTH0_PROVISIONER);
    });

    describe("create", () => {
        it("should create a SPA client with the dApp's fields and the console's tags", async () => {
            clients.create.mockResolvedValueOnce({ data: { client_id: "client_abc" } });

            await expect(provisioner.create(input)).resolves.toBe("client_abc");

            expect(clients.create).toHaveBeenCalledWith({
                app_type: "spa",
                token_endpoint_auth_method: "none",
                grant_types: ["authorization_code"],
                oidc_conformant: true,
                jwt_configuration: { alg: "RS256" },
                ...fields,
            });
        });
    });

    describe("update", () => {
        it("should write only the dApp's fields to its client", async () => {
            await provisioner.update("client_abc", input);

            expect(clients.update).toHaveBeenCalledWith({ client_id: "client_abc" }, fields);
        });
    });
});
