import type { getCompanyFeatures } from "@niho-finance/db";

export function featureSettings(
  features: Pick<
    Awaited<ReturnType<typeof getCompanyFeatures>>,
    "chatNotifications" | "externalApi" | "preapproval" | "expenseRequests"
  > & { customers?: boolean; ai?: boolean },
  owner: boolean,
) {
  return {
    customers: owner && features.customers ? "/customers/stages" : null,
    chatNotifications: owner && features.chatNotifications ? "/settings/chat" : null,
    externalApi: owner && features.externalApi ? "/settings/integrations" : null,
    ai: owner && features.ai ? "/settings/ai" : null,
    preapproval: features.preapproval ? "/settings/requests" : null,
    expenseRequests: features.expenseRequests ? "/settings/expense-items" : null,
  };
}
