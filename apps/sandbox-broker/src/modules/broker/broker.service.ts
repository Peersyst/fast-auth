import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash, randomBytes } from "crypto";
import { Auth0Config } from "../../config/auth0.config";
import { AuthorizeRequest } from "./requests/authorize.request";
import { CallbackRequest } from "./requests/callback.request";
import { TokenRequest } from "./requests/token.request";

/** A dApp's sign-in on its way through Auth0. */
export interface Flow {
    redirectUri: string;
    state: string;
    responseMode: "query" | "web_message";
    /** Whether the sign-in started on the redirect URI's own site, the only site the broker sends a user to with an error. */
    fromDapp: boolean;
    codeChallenge: string;
    /** The broker's own PKCE verifier. Its client has no secret, so this is what redeems Auth0's code. */
    verifier: string;
}

const TTL_MS = 10 * 60 * 1000;
// The user waits on the callback page for Auth0's answer.
const AUTH0_TIMEOUT_MS = 10_000;

/** How to answer a dApp's sign-in, and with what. */
export interface Answer {
    flow: Pick<Flow, "redirectUri" | "state" | "responseMode" | "fromDapp">;
    params: Record<string, string>;
}

/** A value kept until it is taken or its timer expires it. */
interface Kept<T> {
    value: T;
    timer: NodeJS.Timeout;
}

/**
 * Derives a PKCE S256 challenge.
 * @param verifier The verifier.
 * @returns The challenge.
 */
const s256 = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");

/**
 * Signs any dApp in on the sandbox tenant through the broker's one Auth0 client. To the dApp the broker is an Auth0
 * domain: it runs its own sign-in with Auth0 and hands the dApp a code of its own, which redeems for Auth0's tokens.
 */
@Injectable()
export class BrokerService {
    private readonly logger = new Logger(BrokerService.name);
    private readonly auth0: Auth0Config;
    private readonly callbackUrl: string;
    private readonly flows = new Map<string, Kept<Flow>>();
    private readonly codes = new Map<string, Kept<{ flow: Flow; tokens: unknown }>>();

    constructor(config: ConfigService) {
        this.auth0 = config.getOrThrow<Auth0Config>("auth0");
        this.callbackUrl = `${config.getOrThrow<string>("server.publicUrl")}/callback`;
    }

    /**
     * Starts a dApp's sign-in with Auth0, on the broker's client and callback.
     * @param request The dApp's authorize request.
     * @param fromDapp Whether the user comes from the redirect URI's own site.
     * @returns The Auth0 URL to send the user to.
     */
    authorizeUrl(request: AuthorizeRequest, fromDapp: boolean): string {
        if (request.client_id !== this.auth0.clientId) throw new BadRequestException("Unknown client_id");
        const { client_id, redirect_uri, state, code_challenge, response_mode, prompt: _, ...forward } = request;
        const verifier = randomBytes(32).toString("base64url");
        const flow: Flow = {
            redirectUri: redirect_uri,
            state,
            responseMode: response_mode ?? "query",
            fromDapp,
            codeChallenge: code_challenge,
            verifier,
        };
        const params = new URLSearchParams({
            client_id,
            response_type: "code",
            redirect_uri: this.callbackUrl,
            state: this.keep(this.flows, flow),
            code_challenge: s256(verifier),
            code_challenge_method: "S256",
        });
        for (const [name, value] of Object.entries(forward)) if (value !== undefined) params.set(name, value);
        // A sign-in that only identifies the user always shows the login screen, so that no site learns who the user is
        // without them doing anything. A signing request ends on the consent form, which is the user's own action.
        if (!forward.transaction && !forward.delegateAction && !forward.nep413) params.set("prompt", "login");
        return `https://${this.auth0.domain}/authorize?${params}`;
    }

    /**
     * Answers a sign-in that asks to show the user nothing, which auth0-spa-js sends from a hidden iframe to renew tokens.
     * The broker shows the login screen to every sign-in that only identifies the user, so it cannot succeed, and keeping
     * it would only hold a place for 10 minutes.
     * @param request The dApp's authorize request.
     * @param fromDapp Whether the user comes from the redirect URI's own site.
     * @returns That the user has to sign in.
     */
    answerSilently(request: AuthorizeRequest, fromDapp: boolean): Answer {
        return {
            flow: {
                redirectUri: request.redirect_uri,
                state: request.state,
                responseMode: request.response_mode ?? "query",
                fromDapp,
            },
            params: { error: "login_required", error_description: "Login required" },
        };
    }

    /**
     * Finishes a sign-in when Auth0 sends the user back, redeeming Auth0's code with the broker's PKCE verifier.
     * @param request Auth0's callback.
     * @returns The sign-in, and what to send its dApp: a code of the broker's, or an error.
     */
    async finish(request: CallbackRequest): Promise<{ flow: Flow; params: Record<string, string> }> {
        const flow = this.take(this.flows, request.state);
        if (!flow) throw new BadRequestException("This sign-in has expired.");
        if (!request.code) {
            return { flow, params: { error: request.error ?? "server_error", error_description: request.error_description ?? "" } };
        }
        try {
            const response = await fetch(`https://${this.auth0.domain}/oauth/token`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    grant_type: "authorization_code",
                    client_id: this.auth0.clientId,
                    code: request.code,
                    code_verifier: flow.verifier,
                    redirect_uri: this.callbackUrl,
                }),
                signal: AbortSignal.timeout(AUTH0_TIMEOUT_MS),
            });
            if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
            return { flow, params: { code: this.keep(this.codes, { flow, tokens: await response.json() }) } };
        } catch (error) {
            // The sign-in is already taken, so the dApp can only learn of the failure from this answer.
            this.logger.error(`Auth0 could not redeem the code: ${String(error)}`);
            return { flow, params: { error: "server_error", error_description: "Auth0 could not redeem the code" } };
        }
    }

    /**
     * Hands the dApp Auth0's tokens, once, if its PKCE verifier matches the challenge it started with.
     * @param request The dApp's token request.
     * @returns Auth0's tokens.
     */
    redeem(request: TokenRequest): unknown {
        const issued = this.take(this.codes, request.code);
        if (!issued || issued.flow.redirectUri !== request.redirect_uri || issued.flow.codeChallenge !== s256(request.code_verifier)) {
            throw new BadRequestException({ error: "invalid_grant", error_description: "Invalid code" });
        }
        return issued.tokens;
    }

    /**
     * Keeps a value for TTL_MS under a new random key.
     * @param map The map.
     * @param value The value.
     * @returns The key.
     */
    private keep<T>(map: Map<string, Kept<T>>, value: T): string {
        const key = randomBytes(32).toString("base64url");
        const timer = setTimeout(() => map.delete(key), TTL_MS).unref();
        map.set(key, { value, timer });
        return key;
    }

    /**
     * Removes a value and returns it, so that each one is used once.
     * @param map The map.
     * @param key The key.
     * @returns The value, if there was one.
     */
    private take<T>(map: Map<string, Kept<T>>, key: string): T | undefined {
        const kept = map.get(key);
        if (!kept) return undefined;
        map.delete(key);
        // Left running, the timer would hold the key for TTL_MS, and a loop of started and ended sign-ins would pile them up.
        clearTimeout(kept.timer);
        return kept.value;
    }
}
