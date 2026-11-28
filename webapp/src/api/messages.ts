/*
 * Plain English and Filipino for every API error, so screens never show a raw code.
 * Shared by the web version and the phone app (copied by `npm run sync:webapp`).
 * Screens that know better (a field-level PIN error, say) handle those codes first.
 */
import { isApiError } from "./http";

type T = (en: string, fil: string) => string;

const n = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** One sentence (two at most) a member can act on. */
export function errorMessage(e: unknown, t: T): string {
  if (!isApiError(e)) return t("Something went wrong on our side. Please try again.", "May nangyaring mali sa amin. Pakisubukan muli.");
  const d = e.details;
  switch (e.code) {
    case "network":
      return t("We could not reach PS-ACCESS. Check your internet connection and try again.", "Hindi namin maabot ang PS-ACCESS. Tingnan ang iyong internet at subukan muli.");
    case "timeout":
      return t("PS-ACCESS is taking too long to answer. Please try again in a moment.", "Matagal sumagot ang PS-ACCESS. Pakisubukan muli mamaya.");
    case "core_unavailable":
      return t("PSMBFI's records are not available right now. Please try again in a few minutes.", "Hindi pa makuha ang records ng PSMBFI ngayon. Pakisubukan muli pagkalipas ng ilang minuto.");
    case "account_not_found":
      return t("We can't find that member ID or mobile number. Check it against your membership card.", "Hindi namin makita ang member ID o mobile number na iyan. Tingnan ang iyong membership card.");
    case "invalid_credentials": {
      const left = n(d.triesLeft, 0);
      return t(`That PIN does not match. You have ${left} ${left === 1 ? "try" : "tries"} left.`, `Hindi tugma ang PIN. May ${left} subok ka pa.`);
    }
    case "account_locked":
      return t("Too many tries. For your safety, sign-in is paused. Reset your PIN or ask us to call you.", "Masyadong maraming subok. Para sa iyong kaligtasan, naka-pause ang sign-in. I-reset ang PIN o hilinging tawagan ka namin.");
    case "otp_invalid": {
      const left = typeof d.triesLeft === "number" ? d.triesLeft : null;
      return left === null
        ? t("That code is not right. Check the SMS and try again.", "Mali ang code. Tingnan ang SMS at subukan muli.")
        : t(`That code is not right. Check the SMS and try again. ${left} ${left === 1 ? "try" : "tries"} left.`, `Mali ang code. Tingnan ang SMS at subukan muli. May ${left} subok pa.`);
    }
    case "otp_expired":
    case "challenge_not_found":
      return t("That code has expired. Ask for a new code and try again.", "Expired na ang code. Humingi ng bagong code at subukan muli.");
    case "resend_too_soon": {
      const s = n(d.retryAfter, 30);
      return t(`Please wait ${s} seconds before asking for a new code.`, `Maghintay ng ${s} segundo bago humingi ng bagong code.`);
    }
    case "pin_incorrect":
      return t("Your current PIN is not right.", "Mali ang kasalukuyang PIN.");
    case "pin_too_simple":
      return t("Choose a PIN that is harder to guess than repeated or counting numbers.", "Pumili ng PIN na hindi madaling hulaan.");
    case "refresh_invalid":
    case "unauthenticated":
    case "token_expired":
      return t("For your safety, please sign in again.", "Para sa iyong kaligtasan, mag-sign in muli.");
    case "device_not_trusted":
      return t("Fingerprint sign-in is not set up on this device any more. Sign in with your PIN, then turn it on again in My profile.", "Hindi na naka-set up ang fingerprint sign-in sa device na ito. Mag-sign in gamit ang PIN, saka i-on muli sa Aking profile.");
    case "not_eligible": {
      const reasons = Array.isArray(d.reasons) ? (d.reasons as string[]).join(" ") : "";
      return t(`You can't apply for this loan yet. ${reasons}`.trim(), `Hindi ka pa puwedeng mag-apply sa loan na ito. ${reasons}`.trim());
    }
    case "amount_out_of_range":
      return t("That amount is outside what this loan allows. Choose an amount within the limits shown.", "Wala sa pinapayagang halaga ng loan na ito. Pumili ng halaga na pasok sa limitasyon.");
    case "term_not_allowed":
      return t("That number of months is not offered for this loan. Choose one of the terms shown.", "Hindi inaalok ang bilang ng buwan na iyan. Pumili sa mga ipinakitang termino.");
    case "account_not_yours":
      return t("Choose one of your own payout accounts.", "Pumili ng sarili mong payout account.");
    case "shares_must_total_100":
      return t("The shares must add up to 100%.", "Dapat umabot sa 100% ang kabuuang hatian.");
    case "duplicate_account":
      return t("This account is already on your list.", "Nasa listahan mo na ang account na ito.");
    case "document_not_found":
      return t("We could not find that document on your claim. Pull down to refresh and try again.", "Hindi namin makita ang dokumentong iyan sa iyong claim. I-refresh at subukan muli.");
    case "rate_limited":
      return t("Too many requests in a short time. Please wait a minute and try again.", "Masyadong maraming request sa maikling oras. Maghintay ng isang minuto at subukan muli.");
    case "not_found":
      return t("We could not find that record. It may have been updated. Please refresh.", "Hindi namin makita ang record na iyan. Baka na-update na ito. Paki-refresh.");
    case "validation_failed":
      return t("Some details are not in the right form. Please check them and try again.", "May detalyeng hindi tama ang anyo. Pakitingnan at subukan muli.");
    case "dev_tools_disabled":
      return t("Presenter tools are turned off on this server.", "Naka-off ang presenter tools sa server na ito.");
    default:
      return t("Something went wrong on our side. Please try again.", "May nangyaring mali sa amin. Pakisubukan muli.");
  }
}
