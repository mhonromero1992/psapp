/*
 * CORE_MODE=relay: for when PSMBFI's network accepts no inbound connections.
 *
 * PSMBFI runs a small connector inside their network that only makes outbound HTTPS calls:
 *   1. it pushes each member's records as `member.snapshot` events (all active members once,
 *      then whenever something changes) and status changes as ordinary events;
 *   2. it collects members' requests from GET /integration/v1/outbox and reports each result
 *      with POST /integration/v1/outbox/:id/ack.
 * Reads here come from the last pushed snapshot; writes always wait in the outbox.
 */
import { AGENCIES, BANKS, BENEFIT_TYPES, EWALLETS, LOAN_PRODUCTS, MEP_RATE, OFFICES } from "@/data/reference";
import type { ReferenceData } from "@/api/contract";
import { sameMobile } from "../domain/rules";
import type { Stores } from "../stores";
import { CoreNotFoundError, CoreUnavailableError, type CoreGateway, type MemberLookup } from "./gateway";
import type { CoreSnapshot } from "./events";

/** The connector counts as connected if it called within this long. */
const SEEN_MS = 2 * 60_000;

export class RelayCoreGateway implements CoreGateway {
  readonly mode = "relay" as const;
  private lastSeen = 0;

  constructor(private readonly stores: Stores) {}

  /** Called on every request from the connector. */
  touch() {
    this.lastSeen = Date.now();
  }

  async health() {
    return { ok: Date.now() - this.lastSeen < SEEN_MS, latencyMs: null };
  }

  private async snap(memberId: string): Promise<CoreSnapshot> {
    const s = await this.stores.snapshots.get(memberId);
    if (!s) throw new CoreNotFoundError(`Records of ${memberId}`);
    return s.data;
  }

  async findMember(q: { memberId?: string; mobile?: string }): Promise<MemberLookup | null> {
    const id = q.memberId?.trim().toUpperCase().replace(/\s/g, "");
    // A database version looks this up by index; the in-memory version scans.
    for (const { data } of await this.stores.snapshots.values()) {
      const m = data.member;
      if ((id && m.id === id) || (q.mobile && sameMobile(m.mobile, q.mobile))) return { memberId: m.id, mobile: m.mobile, firstName: m.firstName, lastName: m.lastName, status: m.status };
    }
    return null;
  }

  getMember = async (id: string) => (await this.snap(id)).member;
  getContributions = async (id: string) => (await this.snap(id)).contributions;
  getEquity = async (id: string) => (await this.snap(id)).equity;
  getCoverage = async (id: string) => (await this.snap(id)).coverage;
  listLoans = async (id: string) => (await this.snap(id)).loans;
  listClaims = async (id: string) => (await this.snap(id)).claims;
  listPayouts = async (id: string) => (await this.snap(id)).payouts;
  listAssist = async (id: string) => (await this.snap(id)).assist;
  async getReference(): Promise<ReferenceData> {
    return { agencies: AGENCIES, offices: OFFICES, loanProducts: LOAN_PRODUCTS, benefitTypes: BENEFIT_TYPES, banks: [...BANKS], ewallets: [...EWALLETS], mepRate: MEP_RATE };
  }

  private queued(): never {
    throw new CoreUnavailableError("Relay mode: the request waits in the outbox for the on-prem connector");
  }
  updateMember = async (): Promise<never> => this.queued();
  submitLoan = async (): Promise<never> => this.queued();
  submitClaim = async (): Promise<never> => this.queued();
  replaceClaimDocument = async (): Promise<never> => this.queued();
  submitAssist = async (): Promise<never> => this.queued();
  submitCallback = async (): Promise<never> => this.queued();
  submitEnrolment = async (): Promise<never> => this.queued();
}
