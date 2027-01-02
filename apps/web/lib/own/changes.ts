import { runChangeOperation, changeUser } from "@niho-finance/api";
import { todayInJapan, type Db, type OwnSend } from "@niho-finance/db";
import { ownSql } from "@niho-finance/db/own";
import type { Declaration, Change, OperationName, ChangeFinance } from "./server";
import { valuesFor } from "./values";
export function sendOwn(db: Db, own: Declaration): OwnSend {
  return async (change) => {
    const handler = own.changes[change.name as Change["name"]];
    if (!handler) return "excluded";
    const controller = new AbortController();
    const { signal } = controller;
    const payroll = handler.payroll === true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<string>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve("timeout");
        }, 20000);
      });
      const result = handler.run(
        {
          user: null,
          today: () => todayInJapan(),
          sql: ownSql(signal),
          values: valuesFor(db, own.items, changeUser(payroll), signal),
          // A build without operations has no name to call, so the two types do not overlap there.
          call: (async (name: OperationName, input: unknown, options?: { key: string }) =>
            (
              await runChangeOperation(
                db,
                handler.allow,
                payroll,
                change.id,
                name,
                input,
                options?.key ?? null,
                signal,
              )
            ).body) as unknown as ChangeFinance<OperationName>["call"],
        },
        change as Change,
      );
      return await Promise.race([result.then(() => "done"), timeout]);
    } catch {
      return "failed";
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
}
