import {
  runUserOperation,
  runChangeOperation,
  changeUser,
  type OperationUser,
} from "@niho-finance/api";
import { todayInJapan, type Db, type OwnSend } from "@niho-finance/db";
import { ownApproval, type Release } from "./declaration";
import { executeOwn, OwnPaused } from "./exchange";
import { ownValues } from "./values";
import type { Run } from "./protocol";
import type { Manifest } from "./contract";

type Context =
  | { kind: "api"; user: OperationUser; identity: Run["user"]; key: string | null }
  | { kind: "change"; id: string; payroll: boolean };

export function runOwn(
  db: Db,
  own: Release,
  name: string,
  input: Run["input"],
  allow: readonly string[],
  context: Context,
  deadline: number,
) {
  const user = context.kind === "api" ? context.user : changeUser(context.payroll);
  return executeOwn({
    path: own.path,
    approval: () => ownApproval(db, own.hash),
    allow,
    deadline,
    request: {
      type: "run",
      hash: own.hash,
      name,
      input,
      kind: context.kind,
      today: todayInJapan(),
      key: context.kind === "api" ? context.key : null,
      user: context.kind === "api" ? context.identity : null,
    },
    async perform(ask, signal) {
      if (ask.action === "call") {
        if (context.kind === "api")
          return (await runUserOperation(db, user, ask.name, ask.input, ask.key, signal)).body;
        return (
          await runChangeOperation(
            db,
            allow,
            context.payroll,
            context.id,
            ask.name,
            ask.input,
            ask.key,
            signal,
          )
        ).body;
      }
      const data = await ownValues(
        db,
        own.manifest.items,
        user,
        signal,
        ask.on,
        ask.id,
        ask.action === "values.set" ? ask.values : undefined,
      );
      return ask.action === "values.get" ? data.values : null;
    },
  });
}

export function sendOwn(db: Db, own: Release): OwnSend {
  return async (change) => {
    const handler = own.manifest.changes[change.name as keyof Manifest["changes"]];
    if (!handler) return (await ownApproval(db, own.hash)) ? "excluded" : "paused";
    try {
      await runOwn(
        db,
        own,
        change.name,
        change,
        handler.allow,
        { kind: "change", payroll: handler.payroll === true, id: change.id },
        Date.now() + 20000,
      );
      return "done";
    } catch (error) {
      if (error instanceof OwnPaused) return "paused";
      return error instanceof Error && error.message === "timeout" ? "timeout" : "failed";
    }
  };
}
