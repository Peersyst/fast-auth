module.exports = {
    testEnvironment: "node",
    moduleFileExtensions: ["js", "ts", "tsx"],
    rootDir: ".",
    testRegex: ".*\\.spec\\.ts$",
    moduleNameMapper: { "^@fast-auth-near/javascript-provider$": "<rootDir>/../../providers/javascript/src" },
    transform: {
        "^.+\\.tsx?$": ["ts-jest", { tsconfig: { jsx: "react-jsx" } }],
    },
    collectCoverageFrom: ["./test/**/*.ts"],
    coverageThreshold: {
        global: {
            branches: 0,
            statements: 0,
        },
    },
};
