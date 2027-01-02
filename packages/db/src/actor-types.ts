import type { UserRole } from "./prisma";

export interface ExpenseReportActor {
  id: string;
  email: string;
  role: UserRole;
}

export interface ActorOptions {
  /** Recorded as `created_by` and in the audit log. */
  actor: string;
}
