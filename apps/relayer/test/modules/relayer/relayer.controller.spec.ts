import { createServer, Server } from "node:http";
import { AddressInfo } from "node:net";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { exportJWK, generateKeyPair, KeyLike, SignJWT } from "jose";
import request from "supertest";
import { RelayerController } from "../../../src/modules/relayer/relayer.controller";
import { RelayerService } from "../../../src/modules/relayer/relayer.service";

describe("RelayerController", () => {
    let issuerServer: Server;
    let issuer: string;
    let key: KeyLike;
    let unpublishedKey: KeyLike;
    let app: INestApplication;

    // Stands in for the service that pays gas, one method per route.
    const pay = {
        "sign-tx": jest.fn(async (_body: object) => ({ hash: "signed" })),
        "sign-delegate-tx": jest.fn(async (_body: object) => ({ hash: "relayed" })),
    };

    beforeAll(async () => {
        const pair = await generateKeyPair("RS256");
        key = pair.privateKey;
        unpublishedKey = (await generateKeyPair("RS256")).privateKey;
        const keySet = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] });
        issuerServer = createServer((_, res) => res.end(keySet));
        await new Promise<void>((resolve) => issuerServer.listen(0, "127.0.0.1", resolve));
        issuer = `http://127.0.0.1:${(issuerServer.address() as AddressInfo).port}/`;

        app = await createApp();
    });

    const createApp = async () => {
        const config: Record<string, unknown> = {
            "near.guardId": "jwt#issuer",
            "near.issuer": issuer,
        };
        const module = await Test.createTestingModule({
            controllers: [RelayerController],
            providers: [
                { provide: ConfigService, useValue: { get: (name: string) => config[name] } },
                {
                    provide: RelayerService,
                    useValue: { signFastAuthRequest: pay["sign-tx"], signAndSendDelegateAction: pay["sign-delegate-tx"] },
                },
            ],
        }).compile();
        const created = module.createNestApplication();
        await created.init();
        return created;
    };

    afterEach(() => jest.clearAllMocks());

    afterAll(async () => {
        await app.close();
        issuerServer.closeAllConnections();
        issuerServer.close();
    });

    // A request to sign [1, 2, 3], with a token the relayer accepts unless `token` says otherwise.
    const body = async (token: { fatxn?: number[]; signWith?: KeyLike } = {}) => ({
        guard_id: "jwt#issuer",
        algorithm: "eddsa",
        sign_payload: [1, 2, 3],
        receiver_id: "alice.testnet",
        verify_payload: await new SignJWT({ fatxn: token.fatxn ?? [1, 2, 3] })
            .setProtectedHeader({ alg: "RS256", kid: "k1" })
            .setIssuer(issuer)
            .setExpirationTime("5m")
            .sign(token.signWith ?? key),
    });

    describe.each([
        ["sign-tx", "signed"],
        ["sign-delegate-tx", "relayed"],
    ] as const)("POST %s", (route, hash) => {
        const post = (sent: object) => request(app.getHttpServer()).post(`/relayer/fast-auth/${route}`).send(sent);

        it("pays for a request whose token it verified", async () => {
            const sent = await body();

            const response = await post(sent);

            expect([response.status, response.body]).toEqual([201, { hash }]);
            expect(pay[route].mock.calls).toEqual([[sent]]);
        });

        it.each<[string, () => Promise<object>, number, string]>([
            ["is signed by a key the issuer does not publish", () => body({ signWith: unpublishedKey }), 400, "Invalid verify_payload"],
            [
                "was minted for another transaction",
                () => body({ fatxn: [1, 2, 4] }),
                400,
                "verify_payload was not issued for this sign_payload",
            ],
        ])("refuses, without paying, a request whose token %s", async (_, refused, statusCode, message) => {
            const response = await post(await refused());

            expect([response.status, response.body]).toEqual([statusCode, { statusCode, message }]);
            expect(pay[route].mock.calls).toEqual([]);
        });
    });
});
