import { NearRpc } from "../../src/rpc";
import { json, mockUrlFetch, stubFetch } from "../mocks";

const FIRST_RPC = "https://a.rpc";
const SECOND_RPC = "https://b.rpc";
const THIRD_RPC = "https://c.rpc";

const block = { header: { hash: "11111111111111111111111111111111", height: 1 }, chunks: [] };

afterEach(() => jest.useRealTimers());

describe("NearRpc", () => {
    it("moves concurrent requests off a failing provider together", async () => {
        const calls = mockUrlFetch((url) => (url === FIRST_RPC ? json("down", 503) : json({ jsonrpc: "2.0", id: 0, result: block })));
        const rpc = new NearRpc([FIRST_RPC, SECOND_RPC]);

        const results = await Promise.all([rpc.block({ finality: "final" }), rpc.block({ finality: "final" })]);

        expect(calls).toEqual([FIRST_RPC, FIRST_RPC, SECOND_RPC, SECOND_RPC]);
        expect(results.map((result) => result.header.height)).toEqual([1, 1]);
    });

    it("keeps a late failure from sending its retry back to a provider already given up on", async () => {
        let releaseLateFailure = () => {};
        const lateFailure = new Promise<void>((resolve) => (releaseLateFailure = resolve));
        let callsToA = 0;
        const calls = mockUrlFetch(async (url) => {
            if (url === THIRD_RPC) {
                releaseLateFailure();
                return json({ jsonrpc: "2.0", id: 0, result: block });
            }
            if (url === FIRST_RPC && ++callsToA === 2) await lateFailure;
            return json("down", 503);
        });
        const rpc = new NearRpc([FIRST_RPC, SECOND_RPC, THIRD_RPC]);

        await Promise.all([rpc.block({ finality: "final" }), rpc.block({ finality: "final" })]);

        expect(calls).toEqual([FIRST_RPC, FIRST_RPC, SECOND_RPC, THIRD_RPC, THIRD_RPC]);
    });

    it("tries each provider three times before giving up", async () => {
        jest.useFakeTimers();
        const calls = mockUrlFetch(() => json("down", 503));
        const request = new NearRpc([FIRST_RPC, SECOND_RPC]).block({ finality: "final" });
        const rejection = expect(request).rejects.toThrow('503 RPC Network Error: "down"');

        await jest.runAllTimersAsync();

        await rejection;
        expect(calls).toEqual([FIRST_RPC, SECOND_RPC, FIRST_RPC, SECOND_RPC, FIRST_RPC, SECOND_RPC]);
    });

    it("moves to the next provider when one cannot be reached", async () => {
        const calls = mockUrlFetch((url) => {
            if (url === FIRST_RPC) throw new TypeError("Failed to fetch");
            return json({ jsonrpc: "2.0", id: 0, result: block });
        });

        const result = await new NearRpc([FIRST_RPC, SECOND_RPC]).block({ finality: "final" });

        expect(calls).toEqual([FIRST_RPC, SECOND_RPC]);
        expect(result.header.height).toBe(1);
    });

    it("moves to the next provider when one answers with something that is not JSON", async () => {
        const notJson = { ...json(null), json: () => Promise.reject(new SyntaxError("Unexpected token <")) };
        const calls = mockUrlFetch((url) => (url === FIRST_RPC ? notJson : json({ jsonrpc: "2.0", id: 0, result: block })));

        const result = await new NearRpc([FIRST_RPC, SECOND_RPC]).block({ finality: "final" });

        expect(calls).toEqual([FIRST_RPC, SECOND_RPC]);
        expect(result.header.height).toBe(1);
    });

    it("gives up on a provider that does not answer in 30 seconds", async () => {
        jest.useFakeTimers();
        const calls: string[] = [];
        stubFetch((url, init) => {
            calls.push(url);
            const { signal } = init as unknown as { signal: AbortSignal };
            return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
        });
        const rejection = expect(new NearRpc([FIRST_RPC]).block({ finality: "final" })).rejects.toThrow(
            "0 RPC Network Error: Timeout error",
        );

        await jest.advanceTimersByTimeAsync(29_999);
        expect(calls).toHaveLength(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(calls).toHaveLength(2);
        await jest.runAllTimersAsync();

        await rejection;
        expect(calls).toHaveLength(3);
    });

    it("does not retry a request the node rejected", async () => {
        const calls = mockUrlFetch(() => json({ jsonrpc: "2.0", error: { name: "REQUEST_VALIDATION_ERROR" } }, 400));

        await expect(new NearRpc([FIRST_RPC, SECOND_RPC]).block({ finality: "final" })).rejects.toThrow("400 RPC Error");
        expect(calls).toEqual([FIRST_RPC]);
    });

    it("retries a wait timeout that the provider reports with HTTP 200", async () => {
        const timeout = {
            jsonrpc: "2.0",
            id: 0,
            error: { name: "HANDLER_ERROR", cause: { name: "TIMEOUT_ERROR" }, code: -32000, data: "Timeout" },
        };
        const calls = mockUrlFetch((url) => (url === FIRST_RPC ? json(timeout) : json({ jsonrpc: "2.0", id: 0, result: block })));

        const result = await new NearRpc([FIRST_RPC, SECOND_RPC]).block({ finality: "final" });

        expect(calls).toEqual([FIRST_RPC, SECOND_RPC]);
        expect(result.header.height).toBe(1);
    });

    it("types handler errors by their cause", async () => {
        mockUrlFetch(() =>
            json({
                jsonrpc: "2.0",
                id: 0,
                error: {
                    name: "HANDLER_ERROR",
                    cause: { name: "TOO_MANY_ACCESS_KEYS" },
                    code: -32000,
                    data: "Account x has more than 100 access keys",
                },
            }),
        );

        await expect(new NearRpc([FIRST_RPC]).block({ finality: "final" })).rejects.toMatchObject({ type: "TOO_MANY_ACCESS_KEYS" });
    });

    it("rejects a query whose result carries an error", async () => {
        const result = { error: "access key ed25519:abc does not exist while viewing", logs: [], block_height: 1 };
        mockUrlFetch(() => json({ jsonrpc: "2.0", id: 0, result }));
        const query = new NearRpc([FIRST_RPC]).query({
            request_type: "view_access_key",
            finality: "optimistic",
            account_id: "alice.testnet",
            public_key: "ed25519:abc",
        });

        await expect(query).rejects.toMatchObject({
            type: "AccessKeyDoesNotExist",
            message: `Querying failed: access key ed25519:abc does not exist while viewing.\n${JSON.stringify(result, null, 2)}`,
        });
    });

    it("reads a view method's JSON result", async () => {
        const calls: { params: object }[] = [];
        stubFetch(async (_url, init) => {
            calls.push(JSON.parse(init.body));
            return json({ jsonrpc: "2.0", id: 0, result: { result: Array.from(Buffer.from('"ed25519:abc"')), logs: [] } });
        });

        const value = await new NearRpc([FIRST_RPC]).viewMethod({
            contractId: "v1.signer",
            methodName: "derived_public_key",
            args: { path: "p" },
        });

        expect(value).toBe("ed25519:abc");
        expect(calls.map((call) => call.params)).toEqual([
            {
                request_type: "call_function",
                finality: "optimistic",
                account_id: "v1.signer",
                method_name: "derived_public_key",
                args_base64: "eyJwYXRoIjoicCJ9",
            },
        ]);
    });
});
