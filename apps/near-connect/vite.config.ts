import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

const testnetAuthUrl = process.env.NEAR_AUTH_TESTNET_AUTH_URL || null;

export default defineConfig({
    plugins: [nodePolyfills({ include: ["buffer"] })],
    define: {
        __NEAR_AUTH_TESTNET_AUTH_URL__: JSON.stringify(testnetAuthUrl),
    },
    build: {
        rollupOptions: {
            input: "./src/index.ts",
            output: {
                entryFileNames: "near-connect.js",
                format: "iife",
            },
        },
    },
});
