import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { getConfigEnv } from "@backend/config";
import { Auth0Config } from "../../config/auth0.config";
import { IAuth0ProvisionerService } from "./interfaces/i-auth0-provisioner.service";
import { Auth0ManagementService } from "./providers/auth0-management/auth0-management.service";
import { FakeProvisionerService } from "./providers/fake/fake.service";
import { AUTH0_PROVISIONER } from "./provisioning.tokens";

/**
 * Builds the provisioner that config selects.
 * @param configService The config service.
 * @returns The Management API provisioner, or the in-memory fake.
 */
function createProvisioner(configService: ConfigService): IAuth0ProvisionerService {
    const { management } = configService.get<Auth0Config>("auth0")!;
    return management === null ? new FakeProvisionerService() : new Auth0ManagementService(management, getConfigEnv());
}

@Module({
    providers: [{ provide: AUTH0_PROVISIONER, inject: [ConfigService], useFactory: createProvisioner }],
    exports: [AUTH0_PROVISIONER],
})
export class ProvisioningModule {}
