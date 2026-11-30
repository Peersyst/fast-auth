import { IsIn, IsOptional, IsString, IsUrl, Length, MaxLength, ValidateBy } from "class-validator";

/** The /authorize request auth0-spa-js sends. Only the params listed here are kept, and passed on to Auth0. */
export class AuthorizeRequest {
    @IsString()
    client_id: string;

    // The broker keeps this, the state and the challenge for every sign-in it starts, so each has a bound.
    @IsUrl({ protocols: ["http", "https"], require_protocol: true, require_tld: false })
    // IsUrl passes some URLs Node cannot parse, and the broker parses this one to answer the dApp.
    @ValidateBy({
        name: "canParse",
        validator: { validate: (url) => URL.canParse(url), defaultMessage: () => "redirect_uri must be a URL" },
    })
    @MaxLength(2048)
    redirect_uri: string;

    @IsString()
    @MaxLength(512)
    state: string;

    /** RFC 7636 allows 43 to 128 characters. */
    @IsString()
    @Length(43, 128)
    code_challenge: string;

    /** `web_message` for popups, which get the answer by postMessage. */
    @IsOptional()
    @IsIn(["query", "web_message"])
    response_mode?: "query" | "web_message";

    /** `none` for auth0-spa-js's silent sign-in, from a hidden iframe. */
    @IsOptional()
    @IsString()
    prompt?: string;

    @IsOptional()
    @IsString()
    scope?: string;

    @IsOptional()
    @IsString()
    audience?: string;

    @IsOptional()
    @IsString()
    nonce?: string;

    /** The signing payloads the Auth0 action shows on the consent screen. */
    @IsOptional()
    @IsString()
    transaction?: string;

    @IsOptional()
    @IsString()
    delegateAction?: string;

    @IsOptional()
    @IsString()
    nep413?: string;
}
