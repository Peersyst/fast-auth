import { json, stubFetch } from "./fetch.mock";

/**
 * Stubs the node's reply to a broadcast and records each request body.
 * @param response The node's reply.
 * @returns The recorded request bodies, updated as they arrive.
 */
export const mockBroadcast = (response: ReturnType<typeof json>) => {
    const bodies: { method: string; params: { signed_tx_base64: string } }[] = [];
    stubFetch(async (_url, init) => {
        bodies.push(JSON.parse(init.body));
        return response;
    });
    return bodies;
};
