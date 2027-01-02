export function aiUnavailable(origin = process.env.NIHO_FINANCE_API_ORIGIN) {
  if (
    process.env.NIHO_FINANCE_ACCESS_TEAM ||
    process.env.NIHO_FINANCE_ACCESS_AUDIENCE ||
    process.env.NIHO_FINANCE_ACCESS_API_AUDIENCE
  )
    return "Cloudflare Access を使う会社では AI との連携を利用できません";
  if (!origin) return "AI との連携には API のサービスの配備が要ります";
  return null;
}
