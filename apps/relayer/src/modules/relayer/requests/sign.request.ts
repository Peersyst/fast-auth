import { JWTPayload, jwtVerify, JWTVerifyGetKey } from "jose";
import { BusinessException } from "../../common/exception/business.exception";
import { RelayerErrorCodes } from "../error/relayer-error-codes";

export class SignRequest {
    guard_id: string;
    sign_payload: number[];
    verify_payload: string;
    algorithm: string;
}

/**
 * The URL of an issuer's JSON Web Key Set, kept under the issuer's path whether or not it ends with a slash.
 * @param issuer The issuer.
 * @returns The JWKS URL.
 */
export const issuerJwksUrl = (issuer: string): URL => new URL(".well-known/jwks.json", issuer.endsWith("/") ? issuer : `${issuer}/`);

/**
 * Validates the Sign Request.
 * @param request The sign request to validate.
 * @param guardId The guard id to validate.
 * @param issuer The issuer to validate.
 * @param jwks The issuer's key set, used to verify the JWT signature.
 */
export const validate = async (request: SignRequest, guardId: string, issuer: string, jwks: JWTVerifyGetKey) => {
    // NOTE: Include more guards if needed
    if (request.guard_id !== guardId) {
        throw new BusinessException(RelayerErrorCodes.INVALID_GUARD_ID);
    }
    // NOTE: Include more algorithms if needed
    if (request.algorithm !== "eddsa" && request.algorithm !== "ecdsa" && request.algorithm !== "secp256k1") {
        throw new BusinessException(RelayerErrorCodes.INVALID_ALGORITHM);
    }
    let payload: JWTPayload;
    try {
        ({ payload } = await jwtVerify(request.verify_payload, jwks, {
            issuer,
            algorithms: ["RS256"],
            requiredClaims: ["exp"],
            clockTolerance: 5,
        }));
    } catch (_) {
        throw new BusinessException(RelayerErrorCodes.INVALID_VERIFY_PAYLOAD);
    }
    try {
        Uint8Array.from(request.sign_payload);
    } catch (_) {
        throw new BusinessException(RelayerErrorCodes.INVALID_SIGN_PAYLOAD);
    }
    // The guard rejects a token whose `fatxn` is not exactly sign_payload, after the relayer has paid the gas.
    const { fatxn } = payload;
    if (
        !Array.isArray(fatxn) ||
        fatxn.length !== request.sign_payload.length ||
        fatxn.some((byte, i) => byte !== request.sign_payload[i])
    ) {
        throw new BusinessException(RelayerErrorCodes.TRANSACTION_PAYLOAD_MISMATCH);
    }
};
