import { ConfigService } from "@nestjs/config";
import { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import helmet from "helmet";
import request from "supertest";

import { API_PREFIX, enableSigningRouteCors } from "../src/cors";
import { RelayerController } from "../src/modules/relayer/relayer.controller";
import { RelayerService } from "../src/modules/relayer/relayer.service";

// Token verification is not what these tests cover. Mocked so they hold however the relayer verifies the token.
jest.mock("../src/modules/relayer/requests/sign.request", () => ({
    ...jest.requireActual("../src/modules/relayer/requests/sign.request"),
    validate: jest.fn(),
}));

const SIGN_TX = `/${API_PREFIX}/relayer/fast-auth/sign-tx`;
const CREATE_ACCOUNT = `/${API_PREFIX}/relayer/fast-auth/create-account`;
const OUTCOME = { hash: "4GXvjMFN6wSxnU9jEVT8HbXP5Yk6yELX9faRSKp6n9fX" };

/**
 * Boots the relayer's routes with CORS on the signing route alone, as in production.
 * @returns The application.
 */
const boot = async (): Promise<NestExpressApplication> => {
    const moduleRef = await Test.createTestingModule({
        controllers: [RelayerController],
        providers: [
            { provide: ConfigService, useValue: { get: (key: string) => (key === "near.issuer" ? "https://issuer.example/" : undefined) } },
            { provide: RelayerService, useValue: { signFastAuthRequest: async () => OUTCOME, createAccount: async () => OUTCOME } },
        ],
    }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    app.use(helmet());
    app.setGlobalPrefix(API_PREFIX);
    enableSigningRouteCors(app);
    return await app.init();
};

/**
 * Sends the preflight the sandbox sends before a JSON POST.
 * @param app The application.
 * @param path The route.
 * @returns The response.
 */
const preflight = (app: NestExpressApplication, path: string) =>
    request(app.getHttpServer())
        .options(path)
        .set("Origin", "null")
        .set("Access-Control-Request-Method", "POST")
        .set("Access-Control-Request-Headers", "content-type");

describe("CORS on the signing route alone", () => {
    let app: NestExpressApplication;

    beforeEach(async () => {
        app = await boot();
    });

    afterEach(async () => {
        await app.close();
    });

    it("answers the sandbox's preflight to the signing route", async () => {
        const response = await preflight(app, SIGN_TX);

        expect(response.status).toBe(204);
        expect(response.headers["access-control-allow-origin"]).toBe("*");
        expect(response.headers["access-control-allow-methods"]).toBe("POST");
        expect(response.headers["access-control-allow-headers"]).toBe("Content-Type");
        expect(response.headers["access-control-allow-credentials"]).toBeUndefined();
    });

    it("lets the sandbox read the signing route's answer", async () => {
        const response = await request(app.getHttpServer()).post(SIGN_TX).set("Origin", "null").send({});

        expect(response.status).toBe(201);
        expect(response.body).toEqual(OUTCOME);
        expect(response.headers["access-control-allow-origin"]).toBe("*");
        expect(response.headers["access-control-allow-credentials"]).toBeUndefined();
    });

    it.each([CREATE_ACCOUNT, `/${API_PREFIX}/relayer/fast-auth/sign-delegate-tx`])("does not answer a preflight to %s", async (route) => {
        const response = await preflight(app, route);

        expect(response.status).toBe(404);
        expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("does not let the sandbox read another route's answer", async () => {
        const response = await request(app.getHttpServer()).post(CREATE_ACCOUNT).set("Origin", "null").send({});

        expect(response.status).toBe(201);
        expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    });
});
