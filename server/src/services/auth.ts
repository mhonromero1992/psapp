/*
 * Signing members in, and keeping them safe.
 *
 * - PINs are hashed with scrypt; 5 wrong PINs pause sign-in for 15 minutes (configurable).
 * - One-time codes: 6 random digits by SMS, valid 5 minutes, 5 tries, only an HMAC is stored.
 * - Sessions: a 15-minute access token (JWT, HS256) and a refresh token "<sessionId>.<secret>"
 *   that rotates on every use; replaying an old refresh token ends the session (stolen token).
 * - Fingerprint sign-in: the device holds a secret released by its fingerprint prompt. (Before
 *   go-live: a Keystore / Secure Enclave key pair signing a server challenge.)
 * - "I forgot my PIN" doubles as first-time activation for existing members: registered mobile,
 *   one-time code, new PIN. Every session of that member ends.
 * - Money actions need a fresh code ("step-up") bound to the member and the purpose.
 */
import { createHash, createHmac, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { errors as joseErrors, jwtVerify, SignJWT } from "jose";
import { memberName } from "@/data/generate";
import { AGENCY_BY_CODE } from "@/data/reference";
import type { Member } from "@/data/types";
import type { AuthSession, AuthTokens, BiometricEnrolResponse, OtpChallenge, SessionUser, StepUpProof, StepUpPurpose } from "@/api/contract";
import type { Config } from "../config";
import { CoreUnavailableError, type CoreGateway, type MemberLookup } from "../core/gateway";
import { digits, maskMobile, pinIsTooSimple, sameMobile } from "../domain/rules";
import { fail } from "../http/errors";
import { deviceKey, type Challenge, type ChallengePurpose, type Stores } from "../stores";
import type { SmsSender } from "./sms";

const DEMO_MEMBER_ID = "PSM-2012-004512";
const MAX_CODE_TRIES = 5;
const ISSUER = "ps-access";
const AUDIENCE = "ps-access-member";

function scrypt(pin: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scryptCb(pin, salt, 32, { N: 16384, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key))));
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const sameHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
const newSecret = () => randomBytes(32).toString("base64url");

export function sessionUser(m: Member): SessionUser {
  return { id: m.id, name: memberName(m), title: `${m.rank} · ${AGENCY_BY_CODE[m.agency]?.name ?? m.agency}`, scope: m.id };
}

export class AuthService {
  /** Codes are signed with their own key, derived from JWT_SECRET (one secret, separate uses). */
  private readonly codeKey: Buffer;

  constructor(
    private readonly cfg: Config,
    private readonly stores: Stores,
    private readonly core: CoreGateway,
    private readonly sms: SmsSender,
  ) {
    this.codeKey = createHmac("sha256", Buffer.from(cfg.auth.jwtSecret)).update("ps-access/one-time-codes").digest();
  }

  private get a() {
    return this.cfg.auth;
  }

  /*
   * PINs, codes and sessions are PS-ACCESS's own, so members can still sign in while PSMBFI's
   * systems are down: who they are and where to send the code then come from the last copy of
   * their records PS-ACCESS holds.
   */
  private async findMember(q: { memberId?: string; mobile?: string }): Promise<MemberLookup | null> {
    try {
      return await this.core.findMember(q);
    } catch (e) {
      if (!(e instanceof CoreUnavailableError)) throw e;
      for (const { data } of await this.stores.snapshots.values()) {
        const m = data.member;
        if ((q.memberId && m.id === q.memberId) || (q.mobile && sameMobile(m.mobile, q.mobile))) return { memberId: m.id, mobile: m.mobile, firstName: m.firstName, lastName: m.lastName, status: m.status };
      }
      throw e;
    }
  }

  private async getMember(memberId: string): Promise<Member> {
    try {
      return await this.core.getMember(memberId);
    } catch (e) {
      if (!(e instanceof CoreUnavailableError)) throw e;
      const cached = await this.stores.snapshots.get(memberId);
      if (cached) return cached.data.member;
      throw e;
    }
  }

  /* ── PINs ── */

  async setPin(memberId: string, pin: string) {
    const salt = randomBytes(16).toString("hex");
    const pinHash = (await scrypt(pin, salt)).toString("hex");
    await this.stores.credentials.put(memberId, { memberId, pinHash, salt, failedAttempts: 0, lockedUntil: null, updatedAt: new Date().toISOString() });
  }

  private async pinMatches(memberId: string, pin: string) {
    const cred = await this.stores.credentials.get(memberId);
    return !!cred && sameHex((await scrypt(pin, cred.salt)).toString("hex"), cred.pinHash);
  }

  /** Demo servers: the sample member signs in with PIN 123456, like the sample data. */
  async seedDemo() {
    if (!(await this.stores.credentials.get(DEMO_MEMBER_ID))) await this.setPin(DEMO_MEMBER_ID, "123456");
  }

  /* ── One-time codes ── */

  private codeHash(challengeId: string, code: string) {
    return createHmac("sha256", this.codeKey).update(`${challengeId}:${code}`).digest("hex");
  }

  private view(ch: Challenge, code: string): OtpChallenge {
    return {
      challengeId: ch.id,
      maskedMobile: maskMobile(ch.mobile),
      expiresAt: new Date(ch.expiresAt).toISOString(),
      resendAfter: Math.max(0, Math.ceil((ch.resendAt - Date.now()) / 1000)),
      ...(this.sms.showsCodes ? { devCode: code } : {}),
    };
  }

  private async send(ch: Challenge, code: string) {
    const minutes = Math.round(this.a.otpTtlSec / 60);
    await this.sms.send(ch.mobile, `${code} is your PS-ACCESS code. It expires in ${minutes} minutes. PSMBFI will never ask you for this code.`);
  }

  private async issue(who: MemberLookup, purpose: ChallengePurpose, deviceId: string | null): Promise<OtpChallenge> {
    const now = Date.now();
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const id = `CH-${randomBytes(12).toString("hex")}`;
    const ch: Challenge = {
      id,
      memberId: who.memberId,
      purpose,
      codeHash: this.codeHash(id, code),
      mobile: who.mobile,
      deviceId,
      expiresAt: now + this.a.otpTtlSec * 1000,
      resendAt: now + this.a.otpResendSec * 1000,
      attempts: 0,
    };
    await this.stores.challenges.put(id, ch);
    await this.send(ch, code);
    return this.view(ch, code);
  }

  /** Check a code and use it up. Wrong codes count; the fifth wrong one ends the challenge. */
  private async take(challengeId: string, purpose: ChallengePurpose, code: string, memberId?: string): Promise<Challenge> {
    const ch = await this.stores.challenges.get(challengeId);
    if (!ch || ch.purpose !== purpose || (memberId && ch.memberId !== memberId)) throw fail(400, "challenge_not_found");
    if (ch.expiresAt < Date.now()) {
      await this.stores.challenges.delete(ch.id);
      throw fail(400, "otp_expired");
    }
    if (!sameHex(this.codeHash(ch.id, code), ch.codeHash)) {
      const attempts = ch.attempts + 1;
      if (attempts >= MAX_CODE_TRIES) {
        await this.stores.challenges.delete(ch.id);
        throw fail(400, "otp_expired", "Too many wrong codes. Ask for a new code.");
      }
      await this.stores.challenges.put(ch.id, { ...ch, attempts });
      throw fail(400, "otp_invalid", undefined, { triesLeft: MAX_CODE_TRIES - attempts });
    }
    await this.stores.challenges.delete(ch.id);
    return ch;
  }

  async resend(challengeId: string): Promise<OtpChallenge> {
    const ch = await this.stores.challenges.get(challengeId);
    const now = Date.now();
    if (!ch) throw fail(400, "challenge_not_found");
    if (now < ch.resendAt) throw fail(429, "resend_too_soon", undefined, { retryAfter: Math.ceil((ch.resendAt - now) / 1000) });
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const next: Challenge = { ...ch, codeHash: this.codeHash(ch.id, code), attempts: 0, expiresAt: now + this.a.otpTtlSec * 1000, resendAt: now + this.a.otpResendSec * 1000 };
    await this.stores.challenges.put(ch.id, next);
    await this.send(next, code);
    return this.view(next, code);
  }

  /* ── Sign-in ── */

  private async resolve(account: string): Promise<MemberLookup | null> {
    const id = account.trim().toUpperCase().replace(/\s/g, "");
    if (/^PSM-\d{4}-\d{4,}$/.test(id)) return this.findMember({ memberId: id });
    const d = digits(account);
    return d.length >= 10 ? this.findMember({ mobile: d }) : null;
  }

  async startSignIn(account: string, pin: string, deviceId: string): Promise<OtpChallenge> {
    const who = await this.resolve(account);
    if (!who) {
      if (!this.a.genericSignInErrors) throw fail(404, "account_not_found", undefined, { field: "account" });
      // Take as long as a real PIN check, so the answer time does not reveal which accounts exist.
      await scrypt(pin, "ps-access-no-such-member");
      throw fail(401, "invalid_credentials", undefined, { triesLeft: this.a.maxPinTries });
    }
    const cred = await this.stores.credentials.get(who.memberId);
    const now = Date.now();
    if (!cred) throw fail(401, "invalid_credentials", 'No PIN is set for this member yet. Use "I forgot my PIN" to set one.', { triesLeft: this.a.maxPinTries, pinNotSet: true });
    if (cred.lockedUntil && cred.lockedUntil > now) throw fail(423, "account_locked", undefined, { unlockAt: new Date(cred.lockedUntil).toISOString() });
    if (!(await this.pinMatches(who.memberId, pin))) {
      const failed = cred.failedAttempts + 1;
      const locked = failed >= this.a.maxPinTries;
      const lockedUntil = locked ? now + this.a.lockMinutes * 60_000 : null;
      await this.stores.credentials.put(who.memberId, { ...cred, failedAttempts: locked ? 0 : failed, lockedUntil });
      if (locked) throw fail(423, "account_locked", undefined, { unlockAt: new Date(lockedUntil!).toISOString() });
      throw fail(401, "invalid_credentials", undefined, { triesLeft: this.a.maxPinTries - failed });
    }
    if (cred.failedAttempts || cred.lockedUntil) await this.stores.credentials.put(who.memberId, { ...cred, failedAttempts: 0, lockedUntil: null });
    return this.issue(who, "sign-in", deviceId);
  }

  async verifySignIn(challengeId: string, code: string, deviceId: string): Promise<AuthSession> {
    const ch = await this.take(challengeId, "sign-in", code);
    return this.createSession(ch.memberId, deviceId);
  }

  private async tokens(sessionId: string, memberId: string, secret: string): Promise<AuthTokens> {
    const accessToken = await new SignJWT({ sid: sessionId, scope: "member" })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject(memberId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.a.accessTtlSec}s`)
      .sign(this.a.jwtSecret);
    return { accessToken, refreshToken: `${sessionId}.${secret}`, expiresIn: this.a.accessTtlSec, tokenType: "Bearer" };
  }

  private async createSession(memberId: string, deviceId: string): Promise<AuthSession> {
    const member = await this.getMember(memberId);
    const now = Date.now();
    const id = `SE-${randomBytes(12).toString("hex")}`;
    const secret = newSecret();
    await this.stores.sessions.put(id, { id, memberId, deviceId, refreshHash: sha(secret), usedHashes: [], createdAt: now, expiresAt: now + this.a.refreshTtlSec * 1000, lastUsedAt: now, revoked: false });
    const device = await this.stores.devices.get(deviceKey(memberId, deviceId));
    return { ...(await this.tokens(id, memberId, secret)), user: sessionUser(member), biometric: !!device };
  }

  async refresh(refreshToken: string): Promise<AuthTokens> {
    const [sid, secret] = refreshToken.split(".", 2);
    const s = sid && secret ? await this.stores.sessions.get(sid) : undefined;
    if (!s || s.revoked || s.expiresAt < Date.now()) throw fail(401, "refresh_invalid");
    const h = sha(secret);
    if (h !== s.refreshHash) {
      // An old refresh token used again: someone has a copy. End the session for safety.
      if (s.usedHashes.includes(h)) await this.stores.sessions.put(s.id, { ...s, revoked: true });
      throw fail(401, "refresh_invalid");
    }
    const next = newSecret();
    await this.stores.sessions.put(s.id, { ...s, refreshHash: sha(next), usedHashes: [...s.usedHashes.slice(-20), h], lastUsedAt: Date.now() });
    return this.tokens(s.id, s.memberId, next);
  }

  async signOut(refreshToken?: string, sessionId?: string) {
    const sid = sessionId ?? refreshToken?.split(".", 2)[0];
    if (!sid) return;
    const s = await this.stores.sessions.get(sid);
    if (!s) return;
    if (!sessionId) {
      const h = sha(refreshToken!.split(".", 2)[1] ?? "");
      if (h !== s.refreshHash && !s.usedHashes.includes(h)) return;
    }
    await this.stores.sessions.put(s.id, { ...s, revoked: true });
  }

  private async endAllSessions(memberId: string) {
    for (const s of await this.stores.sessions.values()) if (s.memberId === memberId && !s.revoked) await this.stores.sessions.put(s.id, { ...s, revoked: true });
  }

  /** Check an access token; the session must still be open. */
  async authenticate(authorization: string | undefined): Promise<{ memberId: string; sessionId: string }> {
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : null;
    if (!token) throw fail(401, "unauthenticated");
    let sub: string | undefined;
    let sid: unknown;
    try {
      const { payload } = await jwtVerify(token, this.a.jwtSecret, { issuer: ISSUER, audience: AUDIENCE, algorithms: ["HS256"] });
      sub = payload.sub;
      sid = payload.sid;
    } catch (e) {
      if (e instanceof joseErrors.JWTExpired) throw fail(401, "token_expired");
      throw fail(401, "unauthenticated");
    }
    const s = typeof sid === "string" ? await this.stores.sessions.get(sid) : undefined;
    if (!sub || !s || s.revoked || s.memberId !== sub || s.expiresAt < Date.now()) throw fail(401, "unauthenticated");
    return { memberId: sub, sessionId: s.id };
  }

  /* ── Fingerprint ── */

  async enrolDevice(memberId: string, deviceId: string): Promise<BiometricEnrolResponse> {
    const secret = newSecret();
    await this.stores.devices.put(deviceKey(memberId, deviceId), { memberId, deviceId, secretHash: sha(secret), createdAt: Date.now() });
    return { deviceId, deviceSecret: secret };
  }

  async removeDevice(memberId: string, deviceId: string) {
    await this.stores.devices.delete(deviceKey(memberId, deviceId));
  }

  async biometricSignIn(memberId: string, deviceId: string, secret: string): Promise<AuthSession> {
    const d = await this.stores.devices.get(deviceKey(memberId, deviceId));
    if (!d || !sameHex(sha(secret), d.secretHash)) throw fail(401, "device_not_trusted");
    const cred = await this.stores.credentials.get(memberId);
    if (cred?.lockedUntil && cred.lockedUntil > Date.now()) throw fail(423, "account_locked", undefined, { unlockAt: new Date(cred.lockedUntil).toISOString() });
    return this.createSession(memberId, deviceId);
  }

  /* ── PIN reset / activation, change, step-up ── */

  async startPinReset(mobile: string): Promise<OtpChallenge> {
    const who = digits(mobile).length >= 10 ? await this.findMember({ mobile }) : null;
    if (!who) throw fail(404, "account_not_found", "That number is not on any membership record.", { field: "mobile" });
    return this.issue(who, "pin-reset", null);
  }

  async verifyPinReset(challengeId: string, code: string): Promise<{ resetToken: string }> {
    const ch = await this.take(challengeId, "pin-reset", code);
    const id = `RT-${randomBytes(12).toString("hex")}`;
    const secret = newSecret();
    await this.stores.resetTokens.put(id, { id, memberId: ch.memberId, secretHash: sha(secret), expiresAt: Date.now() + 10 * 60_000 });
    return { resetToken: `${id}.${secret}` };
  }

  async completePinReset(resetToken: string, newPin: string) {
    const [id, secret] = resetToken.split(".", 2);
    const rec = id && secret ? await this.stores.resetTokens.get(id) : undefined;
    if (!rec || rec.expiresAt < Date.now() || !sameHex(sha(secret), rec.secretHash)) throw fail(400, "challenge_not_found", "Start the PIN reset again.");
    if (pinIsTooSimple(newPin)) throw fail(422, "pin_too_simple");
    await this.setPin(rec.memberId, newPin);
    await this.stores.resetTokens.delete(rec.id);
    await this.endAllSessions(rec.memberId);
  }

  async changePin(memberId: string, currentPin: string, newPin: string) {
    if (!(await this.pinMatches(memberId, currentPin))) throw fail(422, "pin_incorrect");
    if (pinIsTooSimple(newPin)) throw fail(422, "pin_too_simple");
    await this.setPin(memberId, newPin);
  }

  async startStepUp(memberId: string, purpose: StepUpPurpose): Promise<OtpChallenge> {
    const who = await this.findMember({ memberId });
    if (!who) throw fail(404, "not_found");
    return this.issue(who, `step-up:${purpose}`, null);
  }

  async consumeStepUp(memberId: string, purpose: StepUpPurpose, proof: StepUpProof) {
    await this.take(proof.challengeId, `step-up:${purpose}`, proof.code, memberId);
  }
}
