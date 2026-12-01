// Adapted from HOT Labs' near-connect (https://github.com/hot-dao/near-selector), MIT License.
import { getErrorTypeFromErrorMessage, parseRpcError } from "@near-js/utils";
import { TypedError, type BlockResult, type CodeResult, type Finality, type QueryResponseKind, type RpcQueryRequest } from "@near-js/types";

const TIMEOUT_MS = 30_000;
const TRIES_PER_PROVIDER = 3;
const RETRY_DELAY_MS = 500;

let nextId = 0;

// The node gave no verdict. The request may never have arrived, so another provider can be tried.
export class NetworkError extends Error {
    constructor(status: number, message: string) {
        super(`${status} RPC Network Error: ${message}`);
    }
}

/**
 * Waits for a delay.
 * @param timeout The delay in milliseconds.
 * @returns A promise that resolves after the delay.
 */
export const wait = (timeout: number) => {
    return new Promise<void>((resolve) => setTimeout(resolve, timeout));
};

export class NearRpc {
    private currentProviderIndex = 0;

    constructor(private readonly providers: string[]) {}

    /**
     * Reads a block.
     * @param params The finality of the block to read.
     * @returns The block.
     */
    async block(params: { finality: Finality }): Promise<BlockResult> {
        return await this.sendJsonRpc("block", params);
    }

    /**
     * Runs an RPC query.
     * @param params The query.
     * @returns The query's result.
     */
    async query<T extends QueryResponseKind>(params: RpcQueryRequest): Promise<T> {
        const result = await this.sendJsonRpc<T & { error?: string }>("query", params);
        // A failed view, such as a missing access key, can come back inside a successful result.
        if (result?.error) {
            throw new TypedError(
                `Querying failed: ${result.error}.\n${JSON.stringify(result, null, 2)}`,
                getErrorTypeFromErrorMessage(result.error, "UntypedError"),
            );
        }
        return result;
    }

    /**
     * Calls a contract's view method.
     * @param args The contract, method and arguments.
     * @returns The method's parsed result.
     */
    async viewMethod<T>(args: { contractId: string; methodName: string; args: object }): Promise<T> {
        const payload = Buffer.from(JSON.stringify(args.args), "utf8").toString("base64");
        const data = await this.query<CodeResult>({
            args_base64: payload,
            finality: "optimistic",
            request_type: "call_function",
            method_name: args.methodName,
            account_id: args.contractId,
        });

        return JSON.parse(Buffer.from(data.result).toString("utf8"));
    }

    /**
     * Sends a JSON-RPC request, retrying across providers on network errors.
     * @param method The RPC method.
     * @param params The RPC parameters.
     * @param attempts The attempts made so far.
     * @returns The RPC result.
     */
    async sendJsonRpc<T>(method: string, params: object, attempts = 0): Promise<T> {
        const index = this.currentProviderIndex;
        const url = this.providers[index];
        const requestStart = Date.now();

        try {
            return await this.send<T>(method, params, url);
        } catch (error) {
            if (error instanceof NetworkError) {
                // Concurrent requests that fail on the same provider move the cursor once, not once each.
                if (this.currentProviderIndex === index) this.currentProviderIndex = (index + 1) % this.providers.length;
                if (attempts + 1 >= this.providers.length * TRIES_PER_PROVIDER) {
                    throw error;
                }

                const needTime = RETRY_DELAY_MS * attempts;
                const spent = Date.now() - requestStart;

                if (spent < needTime) {
                    await wait(needTime - spent);
                }
                return await this.sendJsonRpc(method, params, attempts + 1);
            }

            throw error;
        }
    }

    /**
     * Sends a JSON-RPC request to one provider.
     * @param method The RPC method.
     * @param params The RPC parameters.
     * @param url The provider's URL.
     * @returns The RPC result.
     */
    private async send<T>(method: string, params: object, url: string): Promise<T> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        const failure = (message: string, status = 0) =>
            controller.signal.aborted ? new NetworkError(0, "Timeout error") : new NetworkError(status, message);

        let response;
        try {
            const req = await fetch(url, {
                body: JSON.stringify({ method, params, id: nextId++, jsonrpc: "2.0" }),
                headers: { "Content-Type": "application/json" },
                signal: controller.signal,
                method: "POST",
            }).catch(() => {
                throw failure("Could not reach the NEAR RPC");
            });

            if (!req.ok) {
                const text = await req.text().catch(() => "Unknown error");
                // These statuses reject the request itself, so every provider would answer the same way.
                throw req.status === 400 || req.status === 413
                    ? new TypedError(`${req.status} RPC Error: ${text}`, "REQUEST_ERROR")
                    : new NetworkError(req.status, text);
            }

            response = await req.json().catch(() => {
                throw failure("The NEAR RPC sent a response that is not JSON", req.status);
            });
        } finally {
            clearTimeout(timer);
        }

        if (response.error) {
            if (response.error.cause?.name === "TIMEOUT_ERROR") throw new NetworkError(408, response.error.data ?? "Timeout");

            if (response.error.data && typeof response.error.data === "object") throw parseRpcError(response.error.data);

            const errorMessage = `[${response.error.code}] ${response.error.message}: ${response.error.data}`;
            throw new TypedError(
                errorMessage,
                response.error.cause?.name ?? getErrorTypeFromErrorMessage(response.error.data, response.error.name),
            );
        }

        return response.result;
    }
}
