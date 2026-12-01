interface FetchCall {
    url: string;
    body: Record<string, unknown>;
}

/**
 * Replaces the global fetch.
 * @param handler Answers each request.
 */
export const stubFetch = (handler: (url: string, init: { body: string }) => unknown) => {
    global.fetch = jest.fn(handler) as unknown as typeof fetch;
};

/**
 * Builds a fetch response with a JSON body.
 * @param body The response body.
 * @param status The HTTP status.
 * @returns The response.
 */
export const json = (body: unknown, status = 200) => ({
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
});

/**
 * Stubs fetch and records each request's URL and parsed body.
 * @param respond Answers each request.
 * @returns The recorded requests, updated as they arrive.
 */
export const mockFetch = (respond: (call: FetchCall) => ReturnType<typeof json>) => {
    const calls: FetchCall[] = [];
    stubFetch(async (url, init) => {
        const call = { url, body: JSON.parse(init.body) };
        calls.push(call);
        return respond(call);
    });
    return calls;
};

/**
 * Stubs fetch and records each request's URL.
 * @param respond Answers each request.
 * @returns The requested URLs, updated as they arrive.
 */
export const mockUrlFetch = (respond: (url: string) => ReturnType<typeof json> | Promise<ReturnType<typeof json>>) => {
    const calls: string[] = [];
    stubFetch(async (url) => {
        calls.push(url);
        return await respond(url);
    });
    return calls;
};
