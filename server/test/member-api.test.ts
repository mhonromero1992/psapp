import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { contributionsFor, coverageFor, equityFor, generateAll } from "@/data/generate";
import type { Loan, Member } from "@/data/types";
import { testConfig } from "../src/config";
import { MockCoreGateway } from "../src/core/mock";
import { DEMO, DEVICE, JPEG, makeApp, multipart, signIn, startSignIn } from "./helpers";

let app: FastifyInstance;
let core: MockCoreGateway;

beforeEach(async () => {
  core = new MockCoreGateway();
  ({ app } = await makeApp({}, { core }));
});
afterEach(async () => {
  await app.close();
});

describe("sign-in", () => {
  it("names the field that is wrong, counts PIN tries and pauses after five", async () => {
    const unknown = await startSignIn(app.inject.bind(app), "PSM-1999-000001", DEMO.pin);
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe("account_not_found");

    for (let left = 4; left >= 1; left--) {
      const wrong = await startSignIn(app.inject.bind(app), DEMO.id, "111111");
      expect(wrong.statusCode).toBe(401);
      expect(wrong.json().error).toMatchObject({ code: "invalid_credentials", details: { triesLeft: left } });
    }
    const locked = await startSignIn(app.inject.bind(app), DEMO.id, "111111");
    expect(locked.statusCode).toBe(423);
    expect(locked.json().error.code).toBe("account_locked");
    // Even the right PIN waits until the pause ends.
    expect((await startSignIn(app.inject.bind(app))).statusCode).toBe(423);
  });

  it("can give the same answer for unknown accounts and wrong PINs (GENERIC_SIGNIN_ERRORS)", async () => {
    const { app: strict } = await makeApp({ auth: { ...testConfig().auth, genericSignInErrors: true } });
    const res = await startSignIn(strict.inject.bind(strict), "PSM-1999-000001", DEMO.pin);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("invalid_credentials");
    await strict.close();
  });

  it("accepts the registered mobile in any form and sends a code (shown only by demo servers)", async () => {
    const res = await startSignIn(app.inject.bind(app), "+63 917 482 1196");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ maskedMobile: "0917 ••• 1196", resendAfter: 30 });
    expect(res.json().devCode).toMatch(/^\d{6}$/);
  });

  it("refuses a wrong code, then signs in with the right one", async () => {
    const ch = (await startSignIn(app.inject.bind(app))).json();
    const wrongCode = ch.devCode === "000000" ? "000001" : "000000";
    const bad = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { challengeId: ch.challengeId, code: wrongCode, deviceId: DEVICE } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatchObject({ code: "otp_invalid", details: { triesLeft: 4 } });
    const ok = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { challengeId: ch.challengeId, code: ch.devCode, deviceId: DEVICE } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user).toEqual({ id: DEMO.id, name: "Rowena D. Bautista", title: "PMSg · Philippine National Police", scope: DEMO.id });
    // A code works once.
    const again = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { challengeId: ch.challengeId, code: ch.devCode, deviceId: DEVICE } });
    expect(again.json().error.code).toBe("challenge_not_found");
  });

  it("rotates refresh tokens and ends the session when an old one is replayed", async () => {
    const { session } = await signIn(app);
    const first = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: session.refreshToken } });
    expect(first.statusCode).toBe(200);
    const replay = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: session.refreshToken } });
    expect(replay.json().error.code).toBe("refresh_invalid");
    // The replay ended the session: the newest token no longer works either.
    const newest = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: first.json().refreshToken } });
    expect(newest.statusCode).toBe(401);
  });

  it("signs out with only the refresh token", async () => {
    const { session, headers } = await signIn(app);
    expect((await app.inject({ method: "POST", url: "/v1/auth/sign-out", payload: { refreshToken: session.refreshToken } })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json().error.code).toBe("unauthenticated");
  });

  it("turns on fingerprint sign-in for a device and signs in with it", async () => {
    const { headers } = await signIn(app);
    const enrol = (await app.inject({ method: "POST", url: "/v1/auth/biometric/enrol", headers, payload: { deviceId: DEVICE } })).json();
    const bio = await app.inject({ method: "POST", url: "/v1/auth/biometric", payload: { memberId: DEMO.id, deviceId: DEVICE, deviceSecret: enrol.deviceSecret } });
    expect(bio.statusCode).toBe(200);
    expect(bio.json().biometric).toBe(true);
    const wrong = await app.inject({ method: "POST", url: "/v1/auth/biometric", payload: { memberId: DEMO.id, deviceId: DEVICE, deviceSecret: "nope" } });
    expect(wrong.json().error.code).toBe("device_not_trusted");
  });

  it("resets a forgotten PIN (also first-time activation) and ends old sessions", async () => {
    const { headers } = await signIn(app);
    const start = (await app.inject({ method: "POST", url: "/v1/auth/pin-reset/start", payload: { mobile: "09174821196" } })).json();
    const { resetToken } = (await app.inject({ method: "POST", url: "/v1/auth/pin-reset/verify", payload: { challengeId: start.challengeId, code: start.devCode } })).json();
    const simple = await app.inject({ method: "POST", url: "/v1/auth/pin-reset/complete", payload: { resetToken, newPin: "111111" } });
    expect(simple.json().error.code).toBe("pin_too_simple");
    expect((await app.inject({ method: "POST", url: "/v1/auth/pin-reset/complete", payload: { resetToken, newPin: "246813" } })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/v1/me", headers })).statusCode).toBe(401);
    expect((await startSignIn(app.inject.bind(app), DEMO.id, "246813")).statusCode).toBe(200);
  });

  it("changes the PIN only with the current one", async () => {
    const { headers } = await signIn(app);
    const wrong = await app.inject({ method: "PUT", url: "/v1/me/pin", headers, payload: { currentPin: "999999", newPin: "246813" } });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().error.code).toBe("pin_incorrect");
    expect((await app.inject({ method: "PUT", url: "/v1/me/pin", headers, payload: { currentPin: DEMO.pin, newPin: "246813" } })).statusCode).toBe(204);
  });
});

describe("the member's records", () => {
  it("sends every field of the sample records unchanged (schemas drop nothing)", async () => {
    const { headers } = await signIn(app);
    const res = await app.inject({ method: "GET", url: "/v1/me/bootstrap", headers });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-data-as-of"]).toBeTruthy();
    const snap = res.json();
    const seed = generateAll();
    const member = seed.members.find((m) => m.id === DEMO.id) as Member;
    expect(snap.member).toEqual(member);
    expect(snap.equity).toEqual(equityFor(member));
    expect(snap.contributions).toEqual(contributionsFor(member));
    expect(snap.coverage).toEqual(coverageFor(member));
    expect(snap.loans).toEqual(seed.loans.filter((l) => l.memberId === DEMO.id));
    expect(snap.claims).toEqual(seed.claims.filter((c) => c.memberId === DEMO.id));
    expect(snap.payouts).toEqual(seed.payouts.filter((p) => p.memberId === DEMO.id));
    expect(snap.assist).toEqual(seed.assist.filter((a) => a.memberId === DEMO.id));
    expect(snap.notifications.map((n: { id: string }) => n.id).sort()).toEqual(seed.notifications.filter((n) => n.targetId === DEMO.id).map((n) => n.id).sort());
    expect(snap.stale).toBe(false);
  });

  it("keeps members to their own records", async () => {
    const { headers } = await signIn(app);
    const someoneElse = generateAll().loans.find((l) => l.memberId !== DEMO.id) as Loan;
    expect((await app.inject({ method: "GET", url: `/v1/loans/${someoneElse.id}`, headers })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/me/bootstrap" })).statusCode).toBe(401);
  });

  it("updates contact, branch, beneficiaries and payout accounts", async () => {
    const { headers } = await signIn(app);
    const contact = await app.inject({ method: "PATCH", url: "/v1/me/contact", headers, payload: { mobile: "0918 555 0101", email: "rowena@example.ph" } });
    expect(contact.json()).toMatchObject({ mobile: "0918 555 0101", email: "rowena@example.ph" });
    expect((await app.inject({ method: "PUT", url: "/v1/me/branch", headers, payload: { officeId: "HO" } })).json().officeId).toBe("HO");

    const benes = contact.json().beneficiaries;
    const bad = await app.inject({ method: "PUT", url: "/v1/me/beneficiaries", headers, payload: { beneficiaries: benes.map((b: { share: number }) => ({ ...b, share: 10 })) } });
    expect(bad.json().error.code).toBe("shares_must_total_100");

    const add = await app.inject({ method: "POST", url: "/v1/me/payout-accounts", headers: { ...headers, "idempotency-key": "add-acct-0001" }, payload: { kind: "ewallet", provider: "Maya", accountName: "Rowena D. Bautista", accountNo: "0917 482 1196" } });
    expect(add.statusCode).toBe(201);
    const acct = add.json().payoutAccounts.find((a: { provider: string }) => a.provider === "Maya");
    expect(acct).toMatchObject({ verified: false });
    const dup = await app.inject({ method: "POST", url: "/v1/me/payout-accounts", headers, payload: { kind: "ewallet", provider: "Maya", accountName: "Rowena D. Bautista", accountNo: "09174821196" } });
    expect(dup.json().error.code).toBe("duplicate_account");
    const primary = await app.inject({ method: "PUT", url: `/v1/me/payout-accounts/${acct.id}/primary`, headers });
    expect(primary.json().payoutAccounts.find((a: { id: string }) => a.id === acct.id).primary).toBe(true);
  });
});

describe("loans", () => {
  const application = (stepUp: { challengeId: string; code: string }, extra: Record<string, unknown> = {}) => ({
    productId: "EML", principal: 20_000, termMonths: 12, purpose: "Hospital bills", payoutAccountId: "", channel: "Member App", stepUp, ...extra,
  });

  it("applies with a step-up code, once per idempotency key, and notifies", async () => {
    const { headers } = await signIn(app);
    const snap = (await app.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    const account = snap.member.payoutAccounts.find((a: { verified: boolean }) => a.verified)?.id ?? "";
    const step = (await app.inject({ method: "POST", url: "/v1/auth/step-up", headers, payload: { purpose: "loan.apply" } })).json();
    const body = application({ challengeId: step.challengeId, code: step.devCode }, { payoutAccountId: account });
    const h = { ...headers, "idempotency-key": "loan-apply-0001" };
    const first = await app.inject({ method: "POST", url: "/v1/loans", headers: h, payload: body });
    expect(first.statusCode).toBe(201);
    const loan = first.json();
    expect(loan).toMatchObject({ productId: "EML", principal: 20_000, status: "submitted", memberId: DEMO.id });
    expect(loan.id).toMatch(/^LN-\d{4}-\d{6}$/);

    const replay = await app.inject({ method: "POST", url: "/v1/loans", headers: h, payload: body });
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.json().id).toBe(loan.id);

    const after = (await app.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    expect(after.loans.filter((l: Loan) => l.id === loan.id)).toHaveLength(1);
    expect(after.notifications[0]).toMatchObject({ title: "Emergency Loan application received", link: `/member/loans/${loan.id}` });
  });

  it("checks the rules before using the code", async () => {
    const { headers } = await signIn(app);
    const step = (await app.inject({ method: "POST", url: "/v1/auth/step-up", headers, payload: { purpose: "loan.apply" } })).json();
    const proof = { challengeId: step.challengeId, code: step.devCode };
    const tooMuch = await app.inject({ method: "POST", url: "/v1/loans", headers, payload: application(proof, { principal: 10_000_000 }) });
    expect(tooMuch.json().error.code).toBe("amount_out_of_range");
    const badTerm = await app.inject({ method: "POST", url: "/v1/loans", headers, payload: application(proof, { termMonths: 7 }) });
    expect(badTerm.json().error.code).toBe("term_not_allowed");
    const wrongCode = await app.inject({ method: "POST", url: "/v1/loans", headers, payload: application({ ...proof, code: proof.code === "000000" ? "000001" : "000000" }) });
    expect(wrongCode.statusCode).toBe(400);
    expect(wrongCode.json().error.code).toBe("otp_invalid");
    // The code was not used up by the refused requests.
    expect((await app.inject({ method: "POST", url: "/v1/loans", headers, payload: application(proof) })).statusCode).toBe(201);
  });

  it("presenter tools move a loan step by step, with notifications and the payout", async () => {
    const { headers } = await signIn(app);
    const step = (await app.inject({ method: "POST", url: "/v1/auth/step-up", headers, payload: { purpose: "loan.apply" } })).json();
    const loan = (await app.inject({ method: "POST", url: "/v1/loans", headers, payload: application({ challengeId: step.challengeId, code: step.devCode }) })).json();
    let status = loan.status;
    for (const next of ["evaluation", "approved", "for_release", "released"]) {
      const moved = await app.inject({ method: "POST", url: `/v1/dev/loans/${loan.id}/advance`, headers });
      expect(moved.statusCode).toBe(200);
      status = moved.json().status;
      expect(status).toBe(next);
    }
    const snap = (await app.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    expect(snap.loans.find((l: Loan) => l.id === loan.id).status).toBe("released");
    expect(snap.payouts.some((p: { refId: string }) => p.refId === loan.id)).toBe(true);
    expect(snap.notifications[0].title).toBe("Emergency Loan: money sent to your account");
  });
});

describe("claims, uploads and other requests", () => {
  it("files a claim with an uploaded photo and replaces a returned document", async () => {
    const { headers } = await signIn(app);
    const form = multipart("receipt.jpg", "image/jpeg", JPEG);
    const up = await app.inject({ method: "POST", url: "/v1/uploads", headers: { ...headers, ...form.headers }, payload: form.payload });
    expect(up.statusCode).toBe(201);
    expect(up.json()).toMatchObject({ contentType: "image/jpeg", size: JPEG.length });

    const filing = { type: "IHB", claimantName: "Rowena D. Bautista", claimantRelation: "Member", incidentDate: "2026-11-02", description: "Dengue, 4 days", confinementDays: 4, hospital: "East Avenue Medical Center", amountClaimed: 2000, payoutAccountId: "", documents: [{ name: "Hospital bill", kind: "Document", uploadId: up.json().uploadId }] };
    const claim = await app.inject({ method: "POST", url: "/v1/claims", headers, payload: filing });
    expect(claim.statusCode).toBe(201);
    expect(claim.json().documents).toEqual([{ id: "D1", name: "Hospital bill", kind: "Document", status: "received" }]);

    // Someone else's upload id is refused.
    const stranger = await app.inject({ method: "POST", url: "/v1/claims", headers, payload: { ...filing, documents: [{ name: "x", kind: "Document", uploadId: "UP-unknown" }] } });
    expect(stranger.statusCode).toBe(422);

    // PSMBFI returns the photo (back office); the member is told and sends a new copy.
    await core.backOffice.returnDocument(claim.json().id, "D1", "The photo is blurry");
    const snap = (await app.inject({ method: "GET", url: "/v1/me/bootstrap", headers })).json();
    expect(snap.claims.find((c: { id: string }) => c.id === claim.json().id)).toMatchObject({ status: "returned", documents: [{ id: "D1", status: "reupload" }] });
    expect(snap.notifications[0]).toMatchObject({ title: "Your claim needs another document", tone: "caution" });
    const form2 = multipart("new.jpg", "image/jpeg", JPEG);
    const up2 = (await app.inject({ method: "POST", url: "/v1/uploads", headers: { ...headers, ...form2.headers }, payload: form2.payload })).json();
    const replaced = await app.inject({ method: "PUT", url: `/v1/claims/${claim.json().id}/documents/D1`, headers, payload: { uploadId: up2.uploadId } });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json().documents[0].status).toBe("received");
    const missing = await app.inject({ method: "PUT", url: `/v1/claims/${claim.json().id}/documents/D9`, headers, payload: { uploadId: up2.uploadId } });
    expect(missing.json().error.code).toBe("document_not_found");
  });

  it("refuses files that are not photos or PDFs", async () => {
    const { headers } = await signIn(app);
    const form = multipart("virus.exe", "application/x-msdownload", Buffer.from("MZ"));
    const res = await app.inject({ method: "POST", url: "/v1/uploads", headers: { ...headers, ...form.headers }, payload: form.payload });
    expect(res.statusCode).toBe(415);
  });

  it("takes assistance and call-back requests (call-backs also signed out) and enrolments", async () => {
    const { headers } = await signIn(app);
    const assist = await app.inject({ method: "POST", url: "/v1/assist", headers, payload: { kind: "travel", topic: "Visa appointment", details: "Need help with a travel clearance", preferredDate: null } });
    expect(assist.statusCode).toBe(201);
    expect(assist.json()).toMatchObject({ status: "received", memberId: DEMO.id });

    const visitor = await app.inject({ method: "POST", url: "/v1/callbacks", payload: { name: "Juan Dela Cruz", mobile: "0917 000 1111", topic: "Enrolment", when: "Tomorrow morning" } });
    expect(visitor.statusCode).toBe(201);
    expect(visitor.json().memberId).toBeNull();
    const memberCall = await app.inject({ method: "POST", url: "/v1/callbacks", headers, payload: { name: "Rowena", mobile: DEMO.mobile, topic: "Loans", when: "This afternoon" } });
    expect(memberCall.json().memberId).toBe(DEMO.id);

    const enrol = await app.inject({ method: "POST", url: "/v1/enrolments", payload: { firstName: "Mark", middleInitial: "S", lastName: "Reyes", rank: "PCpl", agency: "PNP", unit: "Manila Police District", basePay: 33_000, mobile: "0918 222 3333", email: "", idType: "PNP ID", beneficiaries: 2, via: "Member App" } });
    expect(enrol.statusCode).toBe(201);
    expect(enrol.json()).toMatchObject({ status: "submitted", agency: "PNP" });
  });

  it("marks notifications read", async () => {
    const { headers } = await signIn(app);
    const list = (await app.inject({ method: "GET", url: "/v1/notifications", headers })).json().items;
    expect((await app.inject({ method: "POST", url: `/v1/notifications/${list[0].id}/read`, headers })).statusCode).toBe(204);
    expect((await app.inject({ method: "POST", url: "/v1/notifications/read-all", headers })).statusCode).toBe(204);
    const after = (await app.inject({ method: "GET", url: "/v1/notifications", headers })).json().items;
    expect(after.every((n: { read: boolean }) => n.read)).toBe(true);
  });

  it("reports health, serves reference data and the OpenAPI document", async () => {
    const health = (await app.inject({ method: "GET", url: "/health/ready" })).json();
    expect(health).toMatchObject({ status: "ok", core: { mode: "mock", reachable: true }, outbox: { pending: 0, failed: 0 } });
    const ref = (await app.inject({ method: "GET", url: "/v1/reference" })).json();
    expect(ref.loanProducts).toHaveLength(6);
    expect(ref.agencies).toHaveLength(16);
    const doc = app.swagger() as { paths: Record<string, unknown> };
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(["/v1/auth/sign-in", "/v1/me/bootstrap", "/v1/loans", "/integration/v1/events"]));
  });
});
