/*
 * What PS-ACCESS itself keeps (never the systems of record, which stay at PSMBFI):
 * sign-in credentials and sessions, one-time codes, trusted devices, the members' notification
 * inbox, uploaded documents, the outbox of requests waiting for PSMBFI, cached copies of member
 * records, and idempotency keys.
 *
 * Each store is a small async table, so a database (PostgreSQL, SQL Server, Oracle: one table
 * per store with an id and a JSON column is enough to start) can replace the in-memory version
 * without touching the services. The in-memory version is for demos and tests: it forgets
 * everything on restart.
 */
import type { AppNotification, AssistRequest, Claim, Loan } from "@/data/types";
import type { StepUpPurpose } from "@/api/contract";
import type { CoreSnapshot } from "../core/events";

export interface Table<T> {
  get(id: string): Promise<T | undefined>;
  put(id: string, value: T): Promise<void>;
  delete(id: string): Promise<void>;
  values(): Promise<T[]>;
  /** Demo reset only. */
  clear(): Promise<void>;
}

export class MemoryTable<T> implements Table<T> {
  private readonly rows = new Map<string, T>();
  async get(id: string) {
    return this.rows.get(id);
  }
  async put(id: string, value: T) {
    this.rows.set(id, value);
  }
  async delete(id: string) {
    this.rows.delete(id);
  }
  async values() {
    return [...this.rows.values()];
  }
  async clear() {
    this.rows.clear();
  }
}

/** A member's PIN, hashed with scrypt, and the lock after too many wrong tries. */
export interface Credential {
  memberId: string;
  pinHash: string;
  salt: string;
  failedAttempts: number;
  lockedUntil: number | null;
  updatedAt: string;
}

export type ChallengePurpose = "sign-in" | "pin-reset" | `step-up:${StepUpPurpose}`;

/** A one-time code sent by SMS. Only an HMAC of the code is kept. */
export interface Challenge {
  id: string;
  memberId: string;
  purpose: ChallengePurpose;
  codeHash: string;
  mobile: string;
  deviceId: string | null;
  expiresAt: number;
  resendAt: number;
  attempts: number;
}

/** A signed-in device. The refresh token is "<sessionId>.<secret>"; only a hash of the secret is kept. */
export interface Session {
  id: string;
  memberId: string;
  deviceId: string;
  refreshHash: string;
  /** Earlier refresh secrets: seeing one again means the token was copied, so the session ends. */
  usedHashes: string[];
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number;
  revoked: boolean;
}

export interface TrustedDevice {
  memberId: string;
  deviceId: string;
  secretHash: string;
  createdAt: number;
}

export interface ResetToken {
  id: string;
  memberId: string;
  secretHash: string;
  expiresAt: number;
}

export interface StoredUpload {
  id: string;
  /** The member who uploaded it, or null for enrolment applicants (not members yet). */
  ownerId: string | null;
  name: string;
  contentType: string;
  size: number;
  path: string;
  createdAt: string;
}

export interface IdempotencyRecord {
  key: string;
  fingerprint: string;
  state: "in_progress" | "done";
  status: number;
  body: unknown;
  createdAt: number;
}

export type OutboxType = "loan.submit" | "claim.submit" | "claim.document" | "assist.submit" | "callback.submit" | "enrolment.submit";

/** A request waiting to reach PSMBFI's systems (store and forward). */
export interface OutboxItem {
  id: string;
  type: OutboxType;
  /** PS-ACCESS's reference for the record (LN-…, CL-…), or the claim id for document replacements. */
  ref: string;
  memberId: string | null;
  payload: unknown;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

/** The last copy of a member's records PSMBFI's systems gave us (served, marked stale, when they are offline). */
export interface CachedSnapshot {
  memberId: string;
  data: CoreSnapshot;
  fetchedAt: number;
}

/** Requests accepted while PSMBFI was offline, shown to the member until PSMBFI has them. */
export interface Provisional {
  memberId: string;
  loans: Loan[];
  claims: Claim[];
  assist: AssistRequest[];
}

export interface PushToken {
  memberId: string;
  deviceId: string;
  platform: "ios" | "android" | "web";
  token: string;
  updatedAt: string;
}

export interface Stores {
  credentials: Table<Credential>;
  challenges: Table<Challenge>;
  sessions: Table<Session>;
  devices: Table<TrustedDevice>;
  resetTokens: Table<ResetToken>;
  /** Keyed by member id: that member's inbox, newest first. */
  notifications: Table<AppNotification[]>;
  uploads: Table<StoredUpload>;
  idempotency: Table<IdempotencyRecord>;
  outbox: Table<OutboxItem>;
  snapshots: Table<CachedSnapshot>;
  provisional: Table<Provisional>;
  /** Event ids already processed (value: when). */
  processedEvents: Table<number>;
  pushTokens: Table<PushToken>;
}

export function memoryStores(): Stores {
  return {
    credentials: new MemoryTable(),
    challenges: new MemoryTable(),
    sessions: new MemoryTable(),
    devices: new MemoryTable(),
    resetTokens: new MemoryTable(),
    notifications: new MemoryTable(),
    uploads: new MemoryTable(),
    idempotency: new MemoryTable(),
    outbox: new MemoryTable(),
    snapshots: new MemoryTable(),
    provisional: new MemoryTable(),
    processedEvents: new MemoryTable(),
    pushTokens: new MemoryTable(),
  };
}

export const deviceKey = (memberId: string, deviceId: string) => `${memberId}::${deviceId}`;
