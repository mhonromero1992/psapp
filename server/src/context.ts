/* Everything a route needs, built once in app.ts. */
import type { Config } from "./config";
import type { CoreGateway } from "./core/gateway";
import type { AuthService } from "./services/auth";
import type { EventProcessor } from "./services/events";
import type { MemberService } from "./services/members";
import type { Notifications } from "./services/notifications";
import type { Outbox } from "./services/outbox";
import type { Uploads } from "./services/uploads";
import type { Stores } from "./stores";

export interface Ctx {
  cfg: Config;
  stores: Stores;
  core: CoreGateway;
  auth: AuthService;
  members: MemberService;
  notes: Notifications;
  uploads: Uploads;
  outbox: Outbox;
  events: EventProcessor;
  /** Relay mode: called whenever the on-prem connector makes a request. */
  connectorSeen: () => void;
}
