/*
 * One error shape for every failure: HTTP status + { error: { code, message, messageFil, details,
 * requestId } }. Codes are the contract's ApiErrorCode (src/shared/api/contract.ts).
 */
import type { FastifyError, FastifyInstance } from "fastify";
import type { ApiErrorBody, ApiErrorCode } from "@/api/contract";
import { CoreRejectedError, CoreUnavailableError } from "../core/gateway";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message ?? MESSAGES[code]?.[0] ?? code);
    this.name = "HttpError";
  }
}

/** Default words per code (English, Filipino). Apps usually show their own. */
const MESSAGES: Partial<Record<ApiErrorCode, [string, string]>> = {
  validation_failed: ["Some details are not in the right form.", "May detalyeng hindi tama ang anyo."],
  unauthenticated: ["Please sign in.", "Mag-sign in muna."],
  token_expired: ["Your session expired. Please sign in again.", "Natapos ang session. Mag-sign in muli."],
  forbidden: ["You can't do that with this account.", "Hindi ito puwede sa account na ito."],
  not_found: ["We could not find that record.", "Hindi namin makita ang record na iyan."],
  account_not_found: ["We can't find that member ID or mobile number.", "Hindi namin makita ang member ID o mobile number na iyan."],
  invalid_credentials: ["That member ID or PIN does not match.", "Hindi tugma ang member ID o PIN."],
  account_locked: ["Too many tries. Sign-in is paused for a while.", "Masyadong maraming subok. Naka-pause muna ang sign-in."],
  challenge_not_found: ["That code has expired. Ask for a new one.", "Expired na ang code. Humingi ng bago."],
  otp_invalid: ["That code is not right.", "Mali ang code."],
  otp_expired: ["That code has expired. Ask for a new one.", "Expired na ang code. Humingi ng bago."],
  resend_too_soon: ["Please wait before asking for a new code.", "Maghintay muna bago humingi ng bagong code."],
  refresh_invalid: ["Please sign in again.", "Mag-sign in muli."],
  device_not_trusted: ["Fingerprint sign-in is not set up on this device.", "Hindi naka-set up ang fingerprint sign-in sa device na ito."],
  pin_too_simple: ["Choose a PIN that is harder to guess.", "Pumili ng PIN na hindi madaling hulaan."],
  pin_incorrect: ["Your current PIN is not right.", "Mali ang kasalukuyang PIN."],
  not_eligible: ["You can't apply for this loan yet.", "Hindi ka pa puwedeng mag-apply sa loan na ito."],
  amount_out_of_range: ["That amount is outside this loan's limits.", "Wala sa limitasyon ng loan ang halagang iyan."],
  term_not_allowed: ["That term is not offered for this loan.", "Hindi inaalok ang terminong iyan."],
  account_not_yours: ["Choose one of your own payout accounts.", "Pumili ng sarili mong payout account."],
  shares_must_total_100: ["Beneficiary shares must add up to 100%.", "Dapat 100% ang kabuuang hatian."],
  duplicate_account: ["This account is already on your list.", "Nasa listahan mo na ang account na ito."],
  document_not_found: ["That document is not on this claim.", "Wala ang dokumentong iyan sa claim na ito."],
  idempotency_conflict: ["This request was already sent with different details.", "Naipadala na ang request na ito na may ibang detalye."],
  rate_limited: ["Too many requests. Please wait a minute.", "Masyadong maraming request. Maghintay ng isang minuto."],
  core_unavailable: ["PSMBFI's records are not available right now.", "Hindi makuha ang records ng PSMBFI ngayon."],
  dev_tools_disabled: ["Presenter tools are off on this server.", "Naka-off ang presenter tools sa server na ito."],
  internal: ["Something went wrong on our side.", "May nangyaring mali sa amin."],
};

export const fail = (status: number, code: ApiErrorCode, message?: string, details?: Record<string, unknown>) => new HttpError(status, code, message, details);

function body(code: ApiErrorCode, message: string, requestId: string, details?: Record<string, unknown>): ApiErrorBody {
  return { error: { code, message, messageFil: MESSAGES[code]?.[1], details, requestId } };
}

export function registerErrorHandling(app: FastifyInstance) {
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send(body("not_found", `No route for ${req.method} ${req.url.split("?")[0]}.`, req.id));
  });

  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof HttpError) {
      if (err.code === "rate_limited" && typeof err.details?.retryAfter === "number") reply.header("Retry-After", String(err.details.retryAfter));
      return reply.code(err.status).send(body(err.code, err.message, req.id, err.details));
    }
    if (err instanceof CoreUnavailableError) {
      req.log.warn({ err: err.message }, "core unavailable");
      return reply.code(503).header("Retry-After", "30").send(body("core_unavailable", MESSAGES.core_unavailable![0], req.id));
    }
    if (err instanceof CoreRejectedError) {
      return reply.code(err.status).send(body(err.code, err.message, req.id, err.details));
    }
    const fe = err as FastifyError;
    if (fe.validation) {
      return reply.code(400).send(body("validation_failed", MESSAGES.validation_failed![0], req.id, { issues: fe.validation.map((v) => ({ path: v.instancePath || v.params?.missingProperty || "", message: v.message })) }));
    }
    if (fe.statusCode === 429) return reply.code(429).send(body("rate_limited", MESSAGES.rate_limited![0], req.id));
    if (fe.statusCode === 413 || fe.code === "FST_REQ_FILE_TOO_LARGE" || fe.code === "FST_FILES_LIMIT") {
      return reply.code(413).send(body("validation_failed", "The file is too large.", req.id, { field: "file" }));
    }
    if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) {
      return reply.code(fe.statusCode).send(body("validation_failed", fe.message, req.id));
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send(body("internal", MESSAGES.internal![0], req.id));
  });
}
