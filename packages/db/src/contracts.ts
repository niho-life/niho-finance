// Requires features: contracts
import { addDays, extensionForMime, type CalendarDate } from "@niho-finance/ledger";
import { z } from "zod";
import type { ExpenseReportActor } from "./actor-types";
import { appendAuditLog, type Db } from "./audit";
import { featureColumns, enabledFeatures } from "./company-features";
import {
  CONTRACT_KINDS,
  CONTRACT_KIND_LABELS,
  CONTRACT_STATE_LABELS,
  contractDeadline,
  sameTerms,
  settledAtEntry,
  type ContractKind,
  type ContractRenewal,
  type ContractAmountUnit,
  type ContractDates,
  type ContractState,
  type ContractTerm,
} from "./contract-rules";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { lockDocument, updateDocument } from "./documents";
import { SettingsError } from "./errors";
import { getEffectiveExpenseApprover } from "./expense-approver";
import { newId } from "./ids";
import { queueNotification } from "./notifications";
import type { Contract, Prisma } from "./prisma";
import {
  optionalDate,
  optionalEnumField,
  optionalIdField,
  optionalNonNegativeYen,
  optionalText,
  requiredText,
  enumField,
  optionalIntegerInRange,
  requiredDate,
  idField,
} from "./schemas/fields";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import { eligibleUser, userDisplayName } from "./users";

export type ContractQuery = {
  q?: string;
  kind?: ContractKind;
  assigneeId?: string;
  state?: ContractState;
  partnerId?: string;
  deleted?: boolean;
};

export type ContractInput = {
  title: string;
  partnerId?: string | null;
  counterparty?: string | null;
  kind?: ContractKind;
  agreedOn?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  renewal: ContractRenewal;
  renewMonths?: number | string | null;
  noticeValue?: number | string | null;
  noticeUnit?: "month" | "day" | null;
  amount?: bigint | string | number | null;
  amountUnit?: ContractAmountUnit | null;
  assigneeId?: string | null;
  originalPlace?: string | null;
  note?: string | null;
};

export type ContractDecision =
  | { type: "continue" }
  | { type: "extend"; endsOn: string }
  | { type: "end"; endedOn: string }
  | { type: "reopen" };

type Choice = { id: string; name: string };

type Dates = Omit<ContractDates, "settles"> & { stateLabel: string };

export type ContractRow = Dates & {
  id: string;
  title: string;
  counterparty: string;
  partnerId: string | null;
  kind: ContractKind;
  kindLabel: string;
  amount: bigint | null;
  amountUnit: ContractAmountUnit | null;
  assignee: string | null;
  href: string;
  external: boolean;
};

export type ContractDetail = Dates &
  ContractTerm & {
    id: string;
    revision: number;
    title: string;
    counterparty: string;
    partnerId: string | null;
    kind: ContractKind;
    agreedOn: CalendarDate | null;
    startsOn: CalendarDate | null;
    amount: bigint | null;
    amountUnit: ContractAmountUnit | null;
    assigneeId: string | null;
    assignee: Choice | null;
    originalPlace: string | null;
    note: string | null;
    documents: (Choice & { mime: string })[];
    history: { action: string; at: Date; by: string }[];
    deletedAt: Date | null;
    can: { edit: boolean; decide: boolean; remove: boolean; restore: boolean };
  };

export async function listContracts(
  db: Db,
  user: ExpenseReportActor,
  query: ContractQuery,
  today: CalendarDate,
): Promise<ContractRow[]> {
  return (await contractRows(db, user, query, today)).map(({ row }) => row);
}

export async function countContractReviews(db: Db, today: CalendarDate): Promise<number> {
  return (await reviews(db, today)).length;
}

export async function getContract(
  db: Db,
  id: string,
  user: ExpenseReportActor,
  today: CalendarDate,
): Promise<ContractDetail | null> {
  return detail(db, id, user, today);
}

export async function saveContract(
  db: Db,
  id: string | null,
  input: ContractInput,
  user: ExpenseReportActor,
  options: { expectedRevision?: number | undefined; documentIds: string[]; today: CalendarDate },
): Promise<{ id: string; revision: number }> {
  return save(db, id, input, user, options);
}

export async function decideContract(
  db: Db,
  id: string,
  decision: ContractDecision,
  user: ExpenseReportActor,
  expectedRevision: number,
  today: CalendarDate,
): Promise<void> {
  return decide(db, id, decision, user, expectedRevision, today);
}

export async function removeContract(
  db: Db,
  id: string,
  user: ExpenseReportActor,
  expectedRevision: number,
): Promise<void> {
  return changeDeletion(db, id, user, expectedRevision, false);
}

export async function restoreContract(
  db: Db,
  id: string,
  user: ExpenseReportActor,
  expectedRevision: number,
): Promise<void> {
  return changeDeletion(db, id, user, expectedRevision, true);
}

export async function hasAssignedContracts(db: Db, userId: string): Promise<boolean> {
  return Boolean(
    await db.contract.findFirst({
      where: { assigneeId: userId, deletedAt: null },
      select: { id: true },
    }),
  );
}

export async function contractChoices(
  db: Db,
): Promise<{ partners: Choice[]; assignees: Choice[] }> {
  const [partners, users] = await Promise.all([
    db.partner.findMany({
      where: { isActive: true, mergedIntoId: null },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    db.user.findMany({
      where: eligibleUser(),
      select: { id: true, name: true, email: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return {
    partners,
    assignees: users.map((user) => ({ id: user.id, name: userDisplayName(user) })),
  };
}

export async function loadContractDocument(
  db: Db,
  contractId: string,
  documentId: string,
  user: ExpenseReportActor,
): Promise<{ storageKey: string; mime: string; name: string } | null> {
  return loadFile(db, contractId, documentId, user);
}

export async function queueContractDeadlines(db: Db, now: Date): Promise<void> {
  return queueDeadlines(db, now);
}

const accounting = (user: Pick<ExpenseReportActor, "role">) =>
  user.role === "owner" || user.role === "accountant";

async function flags(db: Db) {
  return enabledFeatures(
    await db.company.findFirst({ orderBy: { createdAt: "asc" }, select: featureColumns }),
  );
}

async function visibility(
  db: Db,
  user: ExpenseReportActor,
): Promise<Prisma.ContractWhereInput | null> {
  if (
    !(await db.user.findFirst({
      where: { id: user.id, email: user.email, ...eligibleUser(), AND: [{ role: user.role }] },
      select: { id: true },
    }))
  )
    return null;
  return accounting(user) ? {} : { assigneeId: user.id, deletedAt: null };
}

function termOf(
  row: Pick<
    Contract,
    "startsOn" | "endsOn" | "renewal" | "renewMonths" | "noticeValue" | "noticeUnit"
  > &
    Partial<Pick<Contract, "confirmedThrough" | "endedOn">>,
): ContractTerm {
  return {
    startsOn: fromDbDateOrNull(row.startsOn),
    endsOn: fromDbDateOrNull(row.endsOn),
    renewal: row.renewal as ContractRenewal,
    renewMonths: row.renewMonths,
    noticeValue: row.noticeValue,
    noticeUnit: row.noticeUnit as ContractTerm["noticeUnit"],
    confirmedThrough: fromDbDateOrNull(row.confirmedThrough ?? null),
    endedOn: fromDbDateOrNull(row.endedOn ?? null),
  };
}

function dates(row: Contract, today: CalendarDate) {
  const term = termOf(row);
  const result = contractDeadline(term, today);
  return { ...term, ...result, stateLabel: CONTRACT_STATE_LABELS[result.state] };
}

async function partnerNames(db: Db) {
  const partners = await db.partner.findMany({
    select: { id: true, name: true, mergedIntoId: true },
  });
  const byId = new Map(partners.map((p) => [p.id, p]));
  return (id: string) => {
    let partner = byId.get(id);
    const visited = new Set<string>();
    while (partner?.mergedIntoId && !visited.has(partner.id)) {
      visited.add(partner.id);
      partner = byId.get(partner.mergedIntoId);
    }
    return partner;
  };
}

const assigneeSelect = { id: true, name: true, email: true } as const;

const documentSelect = { id: true, originalName: true, mime: true } as const;

function fileName(doc: { id: string; originalName: string | null; mime: string }) {
  return doc.originalName ?? doc.id + "." + (extensionForMime(doc.mime) ?? "bin");
}

async function contractRows(
  db: Db,
  user: ExpenseReportActor,
  query: ContractQuery,
  today: CalendarDate,
) {
  const features = await flags(db);
  const visible = await visibility(db, user);
  if (!features.contracts || !visible || (query.deleted && !accounting(user))) return [];
  const resolve = await partnerNames(db);
  const rows: {
    row: ContractRow;
    source: Pick<Contract, "agreedOn" | "startsOn" | "endsOn" | "originalPlace" | "renewal">;
  }[] = [];
  const records = await db.contract.findMany({
    where: {
      AND: [
        visible,
        {
          deletedAt: query.deleted ? { not: null } : null,
          ...(query.kind ? { kind: query.kind } : {}),
          ...(query.assigneeId
            ? { assigneeId: query.assigneeId === "none" ? null : query.assigneeId }
            : {}),
        },
      ],
    },
    include: { assignee: { select: assigneeSelect } },
  });
  for (const source of records) {
    const partner = source.partnerId ? resolve(source.partnerId) : null;
    const kind = source.kind as ContractKind;
    const { periodEnd, deadline, state, stateLabel } = dates(source, today);
    rows.push({
      source: {
        agreedOn: source.agreedOn,
        startsOn: source.startsOn,
        endsOn: source.endsOn,
        originalPlace: source.originalPlace,
        renewal: source.renewal,
      },
      row: {
        id: source.id,
        title: source.title,
        counterparty: partner?.name ?? source.counterparty ?? "",
        partnerId: partner?.id ?? source.partnerId,
        kind,
        kindLabel: CONTRACT_KIND_LABELS[kind],
        periodEnd,
        deadline,
        state,
        stateLabel,
        amount: source.amount,
        amountUnit: source.amountUnit as ContractAmountUnit | null,
        assignee: source.assignee ? userDisplayName(source.assignee) : null,
        href: "/contracts/" + source.id,
        external: false,
      },
    });
  }
  if (
    features.payables &&
    accounting(user) &&
    !query.deleted &&
    (!query.kind || query.kind === "outsourcing") &&
    (!query.assigneeId || query.assigneeId === "none")
  ) {
    const services = await db.serviceContract.findMany({
      where: { cancelledAt: null },
      select: {
        id: true,
        work: true,
        partnerId: true,
        agreedOn: true,
        startsOn: true,
        endsOn: true,
        terminationOn: true,
        rate: true,
        compensationKind: true,
        renewal: true,
      },
    });
    for (const service of services) {
      const partner = resolve(service.partnerId);
      const deadline = fromDbDate(service.terminationOn ?? service.endsOn);
      const state = deadline < today ? "ended" : "active";
      rows.push({
        source: {
          agreedOn: service.agreedOn,
          startsOn: service.startsOn,
          endsOn: service.terminationOn ?? service.endsOn,
          originalPlace: null,
          renewal: service.renewal,
        },
        row: {
          id: service.id,
          title: service.work,
          counterparty: partner?.name ?? "",
          partnerId: partner?.id ?? service.partnerId,
          kind: "outsourcing",
          kindLabel: CONTRACT_KIND_LABELS.outsourcing,
          periodEnd: deadline,
          deadline,
          state,
          stateLabel: CONTRACT_STATE_LABELS[state],
          amount: service.rate,
          amountUnit: service.compensationKind === "monthly" ? "month" : null,
          assignee: null,
          href: "/payables/contracts/" + service.id,
          external: true,
        },
      });
    }
  }
  const q = query.q?.trim().toLowerCase();
  const partnerId = query.partnerId && (resolve(query.partnerId)?.id ?? query.partnerId);
  return rows
    .filter(
      ({ row }) =>
        (query.state ? row.state === query.state : row.state !== "ended") &&
        (!partnerId || row.partnerId === partnerId) &&
        (!q || row.title.toLowerCase().includes(q) || row.counterparty.toLowerCase().includes(q)),
    )
    .sort(
      (a, b) =>
        // A contract without a deadline comes after the others.
        (a.row.deadline ?? "9").localeCompare(b.row.deadline ?? "9") ||
        (a.row.periodEnd ?? "9").localeCompare(b.row.periodEnd ?? "9") ||
        a.row.id.localeCompare(b.row.id),
    );
}

const actions = {
  "contract.create": "登録",
  "contract.update": "変更",
  "contract.continue": "続けることを確認",
  "contract.extend": "期間を延長",
  "contract.end": "終わる日を登録",
  "contract.reopen": "終わりを取り消し",
  "contract.remove": "削除",
  "contract.restore": "復元",
};

async function detail(
  db: Db,
  id: string,
  user: ExpenseReportActor,
  today: CalendarDate,
): Promise<ContractDetail | null> {
  const visible = await visibility(db, user);
  if (!visible || !(await flags(db)).contracts) return null;
  const row = await db.contract.findFirst({
    where: { id, ...visible },
    include: {
      assignee: { select: assigneeSelect },
      documents: { orderBy: { position: "asc" }, select: { document: { select: documentSelect } } },
    },
  });
  if (!row) return null;
  const partner = row.partnerId ? (await partnerNames(db))(row.partnerId) : null;
  const logs = await db.auditLog.findMany({
    where: { entity: "contract", entityId: id, action: { in: Object.keys(actions) } },
    select: { at: true, actor: true, action: true },
    orderBy: [{ at: "desc" }, { id: "desc" }],
  });
  const users = await db.user.findMany({
    where: { email: { in: logs.map((log) => log.actor) } },
    select: assigneeSelect,
  });
  const names = new Map(users.map((u) => [u.email, userDisplayName(u)]));
  const active = !row.deletedAt;
  return {
    id,
    revision: row.revision,
    title: row.title,
    partnerId: partner?.id ?? row.partnerId,
    counterparty: partner?.name ?? row.counterparty ?? "",
    kind: row.kind as ContractKind,
    agreedOn: fromDbDateOrNull(row.agreedOn),
    ...dates(row, today),
    amount: row.amount,
    amountUnit: row.amountUnit as ContractAmountUnit | null,
    assigneeId: row.assigneeId,
    assignee: row.assignee ? { id: row.assignee.id, name: userDisplayName(row.assignee) } : null,
    originalPlace: row.originalPlace,
    note: row.note,
    documents: row.documents.map(({ document }) => ({
      id: document.id,
      name: fileName(document),
      mime: document.mime,
    })),
    history: logs.map((log) => ({
      at: log.at,
      action: actions[log.action as keyof typeof actions],
      by: names.get(log.actor) ?? log.actor,
    })),
    deletedAt: row.deletedAt,
    can: {
      edit: active && accounting(user),
      decide: active,
      remove: active && user.role === "owner",
      restore: !active && user.role === "owner",
    },
  };
}

async function loadFile(db: Db, contractId: string, documentId: string, user: ExpenseReportActor) {
  const visible = await visibility(db, user);
  if (!visible || !(await flags(db)).contracts) return null;
  const link = await db.contractDocument.findFirst({
    where: {
      contractId,
      documentId,
      contract: visible,
      document: { discardedAt: null, status: { not: "voided" } },
    },
    select: { document: { select: { ...documentSelect, storageKey: true } } },
  });
  if (!link) return null;
  const { document } = link;
  return { storageKey: document.storageKey, mime: document.mime, name: fileName(document) };
}

const inputSchema = z.object({
  title: requiredText("件名"),
  partnerId: optionalIdField("取引先"),
  counterparty: optionalText("相手"),
  kind: optionalEnumField("種類", CONTRACT_KINDS).transform((value) => value ?? "other"),
  agreedOn: optionalDate("締結日"),
  startsOn: optionalDate("始まり"),
  endsOn: optionalDate("終わり"),
  renewal: enumField("更新の形", ["auto", "none", "open"]),
  renewMonths: optionalIntegerInRange("更新の期間", 1, 120),
  noticeValue: optionalIntegerInRange("解約の申し出", 0, 999),
  noticeUnit: optionalEnumField("解約の申し出の単位", ["month", "day"]),
  amount: optionalNonNegativeYen("金額"),
  amountUnit: optionalEnumField("金額の単位", ["month", "year", "once"]),
  assigneeId: optionalIdField("担当"),
  originalPlace: optionalText("原本の場所"),
  note: optionalText("メモ", 5000),
});

function validate(input: ContractInput) {
  const data = inputSchema.parse(input);
  const {
    partnerId,
    counterparty,
    startsOn,
    endsOn,
    renewal,
    renewMonths,
    noticeValue,
    noticeUnit,
    amount,
    amountUnit,
  } = data;
  if (Boolean(partnerId) === Boolean(counterparty))
    throw new SettingsError("相手は取引先か名前のどちらか一つを入力してください", {
      field: "counterparty",
    });
  if (renewal === "open" && endsOn)
    throw new SettingsError("期限なしの契約は終わりを空にしてください", { field: "endsOn" });
  if (renewal !== "open" && !endsOn)
    throw new SettingsError("終わりを入力してください", { field: "endsOn" });
  if (startsOn && endsOn && startsOn > endsOn)
    throw new SettingsError("終わりは始まり以後にしてください", { field: "endsOn" });
  if (renewal === "auto" && !renewMonths)
    throw new SettingsError("更新の期間を入力してください", { field: "renewMonths" });
  if (renewal !== "auto" && renewMonths)
    throw new SettingsError("更新の期間を空にしてください", { field: "renewMonths" });
  if (renewal !== "auto" && (noticeValue !== null || noticeUnit))
    throw new SettingsError("解約の申し出を空にしてください", { field: "noticeValue" });
  if ((noticeValue === null) !== (noticeUnit === null))
    throw new SettingsError("解約の申し出は期間と単位を一緒に入力してください", {
      field: noticeUnit ? "noticeValue" : "noticeUnit",
    });
  if ((amount === null) !== (amountUnit === null))
    throw new SettingsError("金額と単位を一緒に入力してください", {
      field: amountUnit ? "amount" : "amountUnit",
    });
  if (amount !== null && amount > 9223372036854775807n)
    throw new SettingsError("金額が大きすぎます", { field: "amount" });
  return {
    ...data,
    agreedOn: data.agreedOn ? toDbDate(data.agreedOn) : null,
    startsOn: startsOn ? toDbDate(startsOn) : null,
    endsOn: endsOn ? toDbDate(endsOn) : null,
  };
}

const missing = () => new SettingsError("契約が見つかりません。画面を読み込み直してください");

async function writeAccess(tx: Tx, user: ExpenseReportActor) {
  await lockSettings(tx, "company");
  await lockSettings(tx, "users");
  const visible = await visibility(tx, user);
  if (!visible || !(await flags(tx)).contracts) throw missing();
  return visible;
}

async function current(
  tx: Tx,
  id: string,
  visible: Prisma.ContractWhereInput,
  revision: number | undefined,
  deleted = false,
) {
  const row = await tx.contract.findFirst({
    where: { id, ...visible, deletedAt: deleted ? { not: null } : null },
    include: { documents: { orderBy: { position: "asc" }, select: { documentId: true } } },
  });
  if (!row) throw missing();
  if (row.revision !== revision)
    throw new SettingsError("契約が変更されています。画面を読み込み直してください");
  return row;
}

async function audit(
  tx: Tx,
  user: ExpenseReportActor,
  action: keyof typeof actions,
  before: Contract | null,
  after: Contract & { documents?: { documentId: string }[] },
) {
  await appendAuditLog(tx, {
    entity: "contract",
    entityId: after.id,
    actor: user.email,
    action,
    before,
    after,
  });
}

async function checkDocuments(tx: Tx, ids: string[]) {
  for (const id of [...ids].sort()) {
    const doc = await lockDocument(tx, id, "有効な証憑を選んでください").catch((error: unknown) => {
      if (error instanceof SettingsError)
        throw new SettingsError(error.message, { field: "documentId" });
      throw error;
    });
    if (doc.status === "voided")
      throw new SettingsError("有効な証憑を選んでください", { field: "documentId" });
  }
}

async function save(
  db: Db,
  id: string | null,
  input: ContractInput,
  user: ExpenseReportActor,
  options: { expectedRevision?: number | undefined; documentIds: string[]; today: CalendarDate },
) {
  return runInTransaction(db, async (tx) => {
    const visible = await writeAccess(tx, user);
    if (!accounting(user)) throw missing();
    const before = id === null ? null : await current(tx, id, visible, options.expectedRevision);
    const data = validate(input);
    if (data.partnerId) {
      const partner = (await partnerNames(tx))(data.partnerId);
      if (!partner) throw new SettingsError("取引先を選んでください", { field: "partnerId" });
      data.partnerId = partner.id;
    }
    if (
      data.assigneeId &&
      data.assigneeId !== before?.assigneeId &&
      !(await tx.user.findFirst({
        where: { id: data.assigneeId, ...eligibleUser() },
        select: { id: true },
      }))
    )
      throw new SettingsError("担当を選び直してください", { field: "assigneeId" });
    const ids = [
      ...new Set(
        z
          .object({ documentId: z.array(idField("証憑")) })
          .parse({ documentId: options.documentIds }).documentId,
      ),
    ];
    await checkDocuments(tx, ids);
    for (const documentId of ids) {
      const doc = await tx.document.findUniqueOrThrow({ where: { id: documentId } });
      if (doc.staging === "staged")
        await tx.document.update({ where: { id: documentId }, data: { staging: "keeping" } });
      await updateDocument(
        tx,
        {
          id: documentId,
          kind: "contract",
          ...(doc.txnDate === null && data.agreedOn ? { txnDate: fromDbDate(data.agreedOn) } : {}),
          ...(doc.amount === null && data.amount !== null ? { amount: data.amount } : {}),
          ...(doc.partnerId === null && doc.partnerName === null
            ? { partnerId: data.partnerId, partnerName: data.counterparty }
            : {}),
        },
        { actor: user.email },
      );
    }
    const term = termOf(data);
    const settled = settledAtEntry(term, options.today);
    const confirmedThrough = settled && toDbDate(settled);
    const row = before
      ? await tx.contract.update({
          where: { id: before.id },
          data: {
            ...data,
            revision: { increment: 1 },
            ...(sameTerms(termOf(before), term) ? {} : { confirmedThrough }),
          },
        })
      : await tx.contract.create({
          data: { ...data, confirmedThrough, id: newId(), createdById: user.id },
        });
    if (before) await tx.contractDocument.deleteMany({ where: { contractId: row.id } });
    const documents = ids.map((documentId, position) => ({
      contractId: row.id,
      documentId,
      position,
    }));
    if (documents.length) await tx.contractDocument.createMany({ data: documents });
    await audit(tx, user, before ? "contract.update" : "contract.create", before, {
      ...row,
      documents,
    });
    return { id: row.id, revision: row.revision };
  });
}

async function decide(
  db: Db,
  id: string,
  decision: ContractDecision,
  user: ExpenseReportActor,
  revision: number,
  today: CalendarDate,
) {
  await runInTransaction(db, async (tx) => {
    const row = await current(tx, id, await writeAccess(tx, user), revision);
    const invalid = () => new SettingsError("契約の状態を確かめてください");
    const patch: Prisma.ContractUpdateInput = { revision: { increment: 1 } };
    if (decision.type === "reopen") {
      if (!row.endedOn) throw invalid();
      patch.endedOn = null;
    } else {
      if (row.endedOn) throw invalid();
      switch (decision.type) {
        case "continue": {
          const { state, settles } = dates(row, today);
          if (state !== "review" || !settles) throw invalid();
          patch.confirmedThrough = toDbDate(settles);
          break;
        }
        case "extend": {
          const end = toDbDate(requiredDate("終わり").parse(decision.endsOn));
          if (row.renewal !== "none" || !row.endsOn) throw invalid();
          if (end <= row.endsOn)
            throw new SettingsError("今の終わりより後の日を入力してください", { field: "endsOn" });
          patch.endsOn = end;
          break;
        }
        case "end":
          patch.endedOn = toDbDate(requiredDate("終わる日").parse(decision.endedOn));
          break;
        default:
          throw invalid();
      }
    }
    const after = await tx.contract.update({ where: { id }, data: patch });
    await audit(tx, user, ("contract." + decision.type) as keyof typeof actions, row, after);
  });
}

async function changeDeletion(
  db: Db,
  id: string,
  user: ExpenseReportActor,
  revision: number,
  restore: boolean,
) {
  await runInTransaction(db, async (tx) => {
    const visible = await writeAccess(tx, user);
    if (user.role !== "owner") throw missing();
    const row = await current(tx, id, visible, revision, restore);
    if (restore)
      await checkDocuments(
        tx,
        row.documents.map((link) => link.documentId),
      );
    const after = await tx.contract.update({
      where: { id },
      data: {
        deletedAt: restore ? null : new Date(),
        deletedById: restore ? null : user.id,
        revision: { increment: 1 },
      },
    });
    await audit(tx, user, restore ? "contract.restore" : "contract.remove", row, after);
  });
}

async function reviews(db: Db, today: CalendarDate, ids?: string[]) {
  const rows = await db.contract.findMany({
    where: {
      ...(ids ? { id: { in: ids } } : {}),
      deletedAt: null,
      endedOn: null,
      endsOn: { not: null },
    },
  });
  return rows.flatMap((row) => {
    const { state, deadline } = dates(row, today);
    return state === "review" && deadline ? [{ row, deadline }] : [];
  });
}

export async function contractReviews(db: Db, today: CalendarDate) {
  const resolve = await partnerNames(db);
  return (await reviews(db, today)).map(({ row, deadline }) => ({
    id: row.id,
    title: row.title,
    deadline,
    counterparty: (row.partnerId ? resolve(row.partnerId)?.name : row.counterparty) ?? "",
  }));
}

async function recipient(db: Db, row: Contract) {
  if (
    row.assigneeId &&
    (await db.user.findFirst({
      where: { id: row.assigneeId, ...eligibleUser() },
      select: { id: true },
    }))
  )
    return row.assigneeId;
  return (await getEffectiveExpenseApprover(db))?.id;
}

async function queueDeadlines(db: Db, now: Date) {
  const today = todayInJapan(now);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    if (!(await flags(tx)).contracts) return;
    for (const { row, deadline } of await reviews(tx, today)) {
      if (deadline < today) continue;
      const recipientId = await recipient(tx, row);
      if (!recipientId) continue;
      const threshold = addDays(deadline, -7) <= today ? 7 : 30;
      const eventKey = "contract_deadline:" + row.id + ":" + deadline + ":" + threshold;
      if (
        await tx.notification.findFirst({
          where: { kind: "contract_deadline", eventKey },
          select: { id: true },
        })
      )
        continue;
      await queueNotification(tx, {
        recipientId,
        kind: "contract_deadline",
        eventKey,
        resourceId: row.id,
      });
    }
  });
}

export async function visibleContractNotices(
  db: Db,
  recipientId: string,
  kind: string,
  ids: readonly (string | null)[],
  deliveryId?: string,
) {
  if (kind !== "contract_deadline" || !(await flags(db)).contracts) return [];
  const user = await db.user.findFirst({
    where: { id: recipientId, ...eligibleUser() },
    select: { id: true, role: true },
  });
  if (!user) return [];
  const today = todayInJapan();
  const notices: { id: string; detail: string }[] = [];
  const resolve = await partnerNames(db);
  for (const { row, deadline } of await reviews(
    db,
    today,
    ids.filter((id) => id !== null),
  )) {
    if (
      deadline < today ||
      (!accounting(user) && row.assigneeId !== recipientId) ||
      (await recipient(db, row)) !== recipientId
    )
      continue;
    if (
      deliveryId &&
      !(await db.notification.findFirst({
        where: {
          deliveryId,
          recipientId,
          resourceId: row.id,
          eventKey: { startsWith: "contract_deadline:" + row.id + ":" + deadline + ":" },
        },
        select: { id: true },
      }))
    )
      continue;
    const partner = (row.partnerId ? resolve(row.partnerId)?.name : row.counterparty) ?? "";
    notices.push({ id: row.id, detail: row.title + "　" + partner + "　期限 " + deadline });
  }
  return notices;
}

export async function contractExport(
  db: Db,
  user: ExpenseReportActor,
  query: ContractQuery,
  today: CalendarDate,
) {
  if (!accounting(user) || !(await flags(db)).contracts || !(await visibility(db, user)))
    return null;
  return contractRows(db, user, query, today);
}
