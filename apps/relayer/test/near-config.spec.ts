import nearConfig from "../src/config/near.config";

const ENV_KEYS = ["CONFIG_ENV", "NEAR_GUARD_ID", "NEAR_ISSUER"];

describe("near config in production", () => {
    const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);

    beforeEach(() => {
        for (const key of ENV_KEYS) delete process.env[key];
        process.env.CONFIG_ENV = "production";
    });

    afterEach(() => {
        for (const [key, value] of saved) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });

    it("reads the guard and the issuer from the environment", () => {
        process.env.NEAR_GUARD_ID = "jwt#https://login.auth.near.org/";
        process.env.NEAR_ISSUER = "https://login.auth.near.org/";

        const config = nearConfig({});

        expect(config.guardId).toBe("jwt#https://login.auth.near.org/");
        expect(config.issuer).toBe("https://login.auth.near.org/");
    });

    it("refuses to start without a guard", () => {
        process.env.NEAR_ISSUER = "https://login.auth.near.org/";

        expect(() => nearConfig({})).toThrow(/^Error validating config param guardId with value $/);
    });

    it("refuses to start without an issuer", () => {
        process.env.NEAR_GUARD_ID = "jwt#https://login.auth.near.org/";

        expect(() => nearConfig({})).toThrow(/^Error validating config param issuer with value $/);
    });
});
