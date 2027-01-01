export const NOTICE_CALENDAR_PREFIX = "service_contract.notice.";
export const calendarId = (id: string) => `${NOTICE_CALENDAR_PREFIX}${id}`;
export const serviceContractCalendarHref = (ruleKey?: string | null) =>
  ruleKey?.startsWith(NOTICE_CALENDAR_PREFIX)
    ? `/payables/contracts/${ruleKey.slice(NOTICE_CALENDAR_PREFIX.length)}#renewal`
    : null;
