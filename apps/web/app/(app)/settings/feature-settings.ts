import type { getCompanyFeatures } from "@niho-finance/db";

export function featureSettings(
  features: Pick<
    Awaited<ReturnType<typeof getCompanyFeatures>>,
    "chatNotifications" | "externalApi" | "preapproval" | "expenseRequests"
  > & { customers?: boolean },
  owner: boolean,
) {
  return {
    customers: owner && features.customers ? "/customers/stages" : null,
    mail: owner ? "/settings/mail" : null,
    chatNotifications: owner && features.chatNotifications ? "/settings/chat" : null,
    externalApi: owner && features.externalApi ? "/settings/integrations" : null,
    preapproval: features.preapproval ? "/settings/requests" : null,
    expenseRequests: features.expenseRequests ? "/settings/expense-items" : null,
  };
}
