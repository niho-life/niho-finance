import { loadRootEnv } from "./env";
import { STRIPE_KEY_NAME_PATTERN } from "./schemas/imports";

/**
 * The key named `secretName` (12-imports §4.1): `.env` locally, Secret Manager bound to the same
 * name on Cloud Run. `null` when it is not set, or when the name is not a `NIHO_FINANCE_STRIPE_*`
 * variable (no other secret is ever read as a Stripe key).
 */
export function resolveStripeApiKey(
  secretName: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!STRIPE_KEY_NAME_PATTERN.test(secretName)) return null;
  loadRootEnv();
  const value = env[secretName]?.trim();
  return value ? value : null;
}
