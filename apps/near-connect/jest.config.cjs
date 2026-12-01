module.exports = {
    testEnvironment: "node",
    moduleFileExtensions: ["js", "ts"],
    rootDir: ".",
    setupFiles: ["<rootDir>/test/setup.ts"],
    globals: { __NEAR_AUTH_TESTNET_AUTH_URL__: null },
    testRegex: ".*\\.spec\\.ts$",
    collectCoverageFrom: ["./src/**/*.ts"],
    coverageThreshold: { global: { branches: 0, statements: 0 } },
    transform: {
        "^.+\\.ts$": "ts-jest",
    },
};
