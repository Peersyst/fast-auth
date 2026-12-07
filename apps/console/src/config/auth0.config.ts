import { buildConfig, getConfigEnv, validHostName, validOneOf, validRequired } from "@backend/config";

export enum Auth0ProvisionerName {
    MANAGEMENT = "management",
    FAKE = "fake",
}

export interface Auth0ManagementConfig {
    domain: string;
    m2mClientId: string;
    m2mClientSecret: string;
}

export interface Auth0Config {
    /** The tenant domain the console's users sign in on. */
    loginDomain: string;
    consoleClientId: string;
    provisioner: Auth0ProvisionerName;
    /** The Management API settings, null when the provisioner is fake. */
    management: Auth0ManagementConfig | null;
}

/**
 * Builds the Management API configuration.
 * @returns The Management API configuration.
 */
const managementConfig = (): Auth0ManagementConfig => {
    return buildConfig<Auth0ManagementConfig>(
        {
            domain: process.env.AUTH0_MGMT_DOMAIN!,
            m2mClientId: process.env.AUTH0_M2M_CLIENT_ID!,
            m2mClientSecret: process.env.AUTH0_M2M_CLIENT_SECRET!,
        },
        {
            domain: validHostName,
            m2mClientId: validRequired,
            m2mClientSecret: validRequired,
        },
    );
};

/**
 * Builds the Auth0 configuration. Production refuses the fake provisioner.
 * @returns The Auth0 configuration.
 */
export default (): Auth0Config => {
    const provisioner = process.env.AUTH0_PROVISIONER as Auth0ProvisionerName;

    return buildConfig<Auth0Config>(
        {
            loginDomain: process.env.AUTH0_LOGIN_DOMAIN!,
            consoleClientId: process.env.AUTH0_CONSOLE_CLIENT_ID!,
            provisioner,
            management: provisioner === Auth0ProvisionerName.MANAGEMENT ? managementConfig() : null,
        },
        {
            loginDomain: validHostName,
            consoleClientId: validRequired,
            provisioner: validOneOf(
                getConfigEnv() === "production" ? [Auth0ProvisionerName.MANAGEMENT] : Object.values(Auth0ProvisionerName),
            ),
        },
    );
};
