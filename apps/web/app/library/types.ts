import type { ActionResult, ActionError } from "@/lib/action-types";

export type LibraryResult<T = null> = ActionResult<T> | (ActionError & { widens: string[] });
