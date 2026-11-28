import { toast } from "sonner";
import { memberApi } from "@/api";
import type { OtpChallenge } from "@/api/contract";
import { SAMPLE_OTP } from "@/store/session";

type T = (en: string, fil?: string) => string;

/**
 * "Code sent by SMS". Sample data shows the sample code; a demo server sends its code along
 * (`devCode`, never in production); otherwise the toast says where the code went.
 */
export function toastCodeSent(t: T, challenge: OtpChallenge | null, title: [en: string, fil: string] = ["Code sent by SMS", "Naipadala ang code sa SMS"]) {
  const heading = t(title[0], title[1]);
  if (memberApi.mode() === "sample") {
    toast(heading, { description: t(`Sample code for this demo: ${SAMPLE_OTP}`, `Sample code para sa demo: ${SAMPLE_OTP}`) });
  } else if (challenge?.devCode) {
    toast(heading, { description: t(`Code from the demo server: ${challenge.devCode}`, `Code mula sa demo server: ${challenge.devCode}`) });
  } else {
    toast(heading, challenge ? { description: t(`Sent to ${challenge.maskedMobile}`, `Ipinadala sa ${challenge.maskedMobile}`) } : undefined);
  }
}
