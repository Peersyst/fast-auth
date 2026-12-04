Object.assign(globalThis, {
    window: {
        selector: {
            providers: { testnet: ["https://a.rpc"] },
            location: "https://dapp.example/swap?ref=1",
            external: async () => undefined,
        },
    },
});
