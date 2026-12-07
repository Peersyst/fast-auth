import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// One self-contained script, which NEAR Connect runs in its sandboxed iframe.
export default defineConfig({
    plugins: [nodePolyfills({ include: ["buffer"] })],
    build: {
        rollupOptions: {
            input: "src/index.ts",
            output: { entryFileNames: "near-connect.js", format: "iife" },
        },
    },
});
