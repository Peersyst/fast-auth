import { INestApplication } from "@nestjs/common";
import type { Request } from "express";

export const API_PREFIX = "api";
// The relayer controller's sign-tx route, under the global prefix main.ts sets.
const SIGNING_ROUTE = `/${API_PREFIX}/relayer/fast-auth/sign-tx`;

/**
 * Enables CORS for the signing route alone.
 * It allows any origin, because the NEAR Connect executor calls it from a sandbox whose origin is null.
 * @param app The application.
 */
export function enableSigningRouteCors(app: INestApplication): void {
    app.enableCors((req: Request, callback) =>
        callback(null, req.path === SIGNING_ROUTE ? { origin: "*", methods: "POST", allowedHeaders: "Content-Type" } : { origin: false }),
    );
}
