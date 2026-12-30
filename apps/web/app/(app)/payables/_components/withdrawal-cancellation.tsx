import { entryNo, formatYenDisplay } from "@/lib/format";

export function withdrawalCancellation(
  payments?: { no: number; partner: string; amount: string }[],
) {
  if (!payments || payments.length < 2) return null;
  const total = payments.reduce((sum, payment) => sum + BigInt(payment.amount), 0n);
  return {
    confirmLabel: `${payments.length} 件の支払を取り消す`,
    content: (
      <div className="mb-3 break-words">
        <p className="font-bold">
          {payments.length} 件 · {formatYenDisplay(total)} 円
        </p>
        <ul>
          {payments.map((payment) => (
            <li key={payment.no}>
              {payment.partner} · {entryNo(payment.no)}
            </li>
          ))}
        </ul>
      </div>
    ),
  };
}
