import {
    ArgumentsHost,
    BadRequestException,
    Body,
    Catch,
    Controller,
    ExceptionFilter,
    Get,
    Header,
    Headers,
    HttpCode,
    Post,
    Query,
    Res,
    UseFilters,
} from "@nestjs/common";
import type { Response } from "express";
import { Answer, BrokerService } from "./broker.service";
import { AuthorizeRequest } from "./requests/authorize.request";
import { CallbackRequest } from "./requests/callback.request";
import { LogoutRequest } from "./requests/logout.request";
import { TokenRequest } from "./requests/token.request";

/**
 * Reads a URL's origin.
 * @param url The URL.
 * @returns Its origin, if it is a URL.
 */
const originOf = (url?: string): string | undefined => (url && URL.canParse(url) ? new URL(url).origin : undefined);

const EXPIRED_PAGE =
    '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>Sign-in expired</title><p>This sign-in has expired. Close this window and try again.</p></html>";

const FAILED_PAGE =
    '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>Sign-in failed</title><p>This sign-in did not finish. Go back to the app and try again.</p></html>";

/**
 * Answers a dApp's sign-in by redirect, or by postMessage to the window that opened the popup or holds the iframe.
 * @param res The response.
 * @param answer The answer.
 */
function send(res: Response, { flow, params }: Answer): void {
    const response = { ...params, state: flow.state };
    if (flow.responseMode === "web_message") {
        // Only the dApp's origin can read the message. `<` is escaped so that the dApp's state cannot end the script.
        const message = JSON.stringify({ type: "authorization_response", response }).replace(/</g, "\\u003c");
        const origin = JSON.stringify(new URL(flow.redirectUri).origin);
        // A popup the browser has cut off from its opener cannot answer the dApp, which then waits until the popup is
        // closed. The text asks the user for that, and goes once the message is sent.
        res.send(
            '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">' +
                '<title>Sign-in</title><p id="lost">This window lost its link to the app. Close it and try again.</p>' +
                "<script>const target = window.opener || (window.parent !== window && window.parent); " +
                `if (target) { target.postMessage(${message}, ${origin}); document.getElementById("lost").remove(); }</script></html>`,
        );
    } else if (params.error && !flow.fromDapp) {
        // The broker has no list of redirect URIs, and an error asks nothing of the user: with `prompt=none` or a made-up
        // audience, a link to the broker would take them straight to a site of its author's. So an error goes only to
        // the site the sign-in started on. A code goes to any site, as the user signed in for it.
        res.status(400).send(FAILED_PAGE);
    } else {
        const url = new URL(flow.redirectUri);
        for (const [name, value] of Object.entries(response)) url.searchParams.set(name, value);
        res.redirect(url.toString());
    }
}

/**
 * Answers a callback for a sign-in the broker no longer keeps, or cannot read, with a page. Without the sign-in it knows
 * neither the dApp's origin nor its state, so only the user, often in a popup, can end the wait.
 */
@Catch(BadRequestException)
class ExpiredSignInFilter implements ExceptionFilter {
    catch(_: BadRequestException, host: ArgumentsHost): void {
        host.switchToHttp().getResponse<Response>().status(400).send(EXPIRED_PAGE);
    }
}

/** The part of Auth0's API that auth0-spa-js calls, so a dApp uses the broker as its Auth0 domain. */
@Controller()
export class BrokerController {
    constructor(private readonly broker: BrokerService) {}

    /**
     * Starts a dApp's sign-in.
     * @param request The authorize request.
     * @param referer The page the user came from.
     * @param res The response.
     */
    @Get("authorize")
    authorize(@Query() request: AuthorizeRequest, @Headers("referer") referer: string | undefined, @Res() res: Response): void {
        const fromDapp = originOf(referer) === originOf(request.redirect_uri);
        if (request.prompt === "none") {
            send(res, this.broker.answerSilently(request, fromDapp));
            return;
        }
        res.redirect(this.broker.authorizeUrl(request, fromDapp));
    }

    /**
     * Where Auth0 sends the user back. Answers the dApp by redirect, or by postMessage to a popup's opener.
     * @param request Auth0's callback.
     * @param res The response.
     */
    @Get("callback")
    @UseFilters(ExpiredSignInFilter)
    async callback(@Query() request: CallbackRequest, @Res() res: Response): Promise<void> {
        send(res, await this.broker.finish(request));
    }

    /**
     * Redeems the broker's code for Auth0's tokens.
     * @param request The token request.
     * @returns Auth0's tokens.
     */
    @Post("oauth/token")
    @HttpCode(200)
    // RFC 6749 5.1: no cache may keep the tokens.
    @Header("Cache-Control", "no-store")
    @Header("Pragma", "no-cache")
    token(@Body() request: TokenRequest): unknown {
        return this.broker.redeem(request);
    }

    /**
     * Sends the user back to the dApp. It does not end their session on the tenant, which a signing request reuses.
     * @param request The logout request.
     * @param referer The page the user came from.
     * @param res The response.
     */
    @Get("v2/logout")
    logout(@Query() request: LogoutRequest, @Headers("referer") referer: string | undefined, @Res() res: Response): void {
        // Auth0 checks `returnTo` against the client's allowed logout URLs, and the broker has no such list. It sends the
        // user back only to the site they came from, so a link to the broker cannot take them to a site of its author's.
        // Both origins must be known: Chrome follows some URLs that Node cannot parse, and two unknowns are not one site.
        const origin = originOf(request.returnTo);
        if (origin && origin === originOf(referer)) res.redirect(request.returnTo!);
        else res.send("You are signed out.");
    }
}
