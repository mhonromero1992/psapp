/* The members' notification inbox (kept by PS-ACCESS; PSMBFI's systems feed it through events). */
import type { AppNotification } from "@/data/types";
import { nowIso, type NoteInput } from "../domain/records";
import type { Stores } from "../stores";

let seq = Date.now() % 100000;
const KEEP = 500;

export class Notifications {
  constructor(private readonly stores: Stores) {}

  async list(memberId: string): Promise<AppNotification[]> {
    return (await this.stores.notifications.get(memberId)) ?? [];
  }

  async add(memberId: string, n: NoteInput): Promise<AppNotification> {
    const full: AppNotification = { id: `N-${Date.now().toString(36)}${(++seq).toString(36)}`.toUpperCase(), at: nowIso(), read: false, audience: "member", targetId: memberId, ...n };
    const list = await this.list(memberId);
    await this.stores.notifications.put(memberId, [full, ...list].slice(0, KEEP));
    return full;
  }

  async markRead(memberId: string, id: string): Promise<boolean> {
    const list = await this.list(memberId);
    if (!list.some((n) => n.id === id)) return false;
    await this.stores.notifications.put(memberId, list.map((n) => (n.id === id ? { ...n, read: true } : n)));
    return true;
  }

  async markAllRead(memberId: string) {
    const list = await this.list(memberId);
    await this.stores.notifications.put(memberId, list.map((n) => (n.read ? n : { ...n, read: true })));
  }

  /** Demo servers: start with the same inbox as the apps' sample data. */
  async seed(items: AppNotification[]) {
    const byMember = new Map<string, AppNotification[]>();
    for (const n of items) byMember.set(n.targetId, [...(byMember.get(n.targetId) ?? []), n]);
    for (const [memberId, list] of byMember) await this.stores.notifications.put(memberId, list.sort((a, b) => b.at.localeCompare(a.at)));
  }
}
