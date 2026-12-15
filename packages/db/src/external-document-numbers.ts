import { normalizeIssuerName } from "@niho-finance/reader";
import { appendAuditLog } from "./audit";
import { fromDbDate } from "./dates";
import { normalizeEvidenceNumber } from "./evidence-correspondence";
import { SettingsError } from "./errors";
import type { Prisma } from "./prisma";
import type { Tx } from "./transaction";

export function issuerFromName(name: string | null | undefined): string | null {
  const normalized = name ? normalizeIssuerName(name) : "";
  return normalized ? `name:${normalized}` : null;
}

type NumberUse = Omit<Prisma.ExternalDocumentNumberUncheckedCreateInput, "entryId">;
interface NumberPlan {
  use: NumberUse;
  duplicateEntryId: string | null;
  reason: string | null;
}

const entrySelect = { id: true, entryDate: true } as const;

interface NumberInput {
  externalNumber?: string | null | undefined;
  externalIssuer?: string | null | undefined;
  duplicateReason?: string | null | undefined;
  documentId?: string | null;
  partnerId?: string | null;
  amount: bigint;
  payable: boolean;
}

async function resolveNumberIdentity(tx: Tx, input: NumberInput) {
  const document = input.documentId
    ? await tx.document.findUnique({
        where: { id: input.documentId },
        select: {
          evidenceNumber: true,
          evidenceReference: true,
          evidenceIssuerKey: true,
          partnerId: true,
          partnerName: true,
          invoiceRegistrationNumber: true,
        },
      })
    : null;
  const reference = document?.evidenceReference ?? null;
  const number =
    normalizeEvidenceNumber(input.externalNumber) ?? document?.evidenceNumber ?? reference;
  if (!number) return null;
  const inputPartnerId = input.partnerId ?? document?.partnerId ?? null;
  const partner = inputPartnerId
    ? await tx.partner.findUnique({
        where: { id: inputPartnerId },
        select: { id: true, name: true, invoiceRegistrationNumber: true, mergedIntoId: true },
      })
    : null;
  const canonical = partner?.mergedIntoId
    ? ((await tx.partner.findUnique({
        where: { id: partner.mergedIntoId },
        select: { id: true, name: true, invoiceRegistrationNumber: true },
      })) ?? partner)
    : partner;
  const partnerId = canonical?.id ?? null;
  const registration = canonical?.invoiceRegistrationNumber ?? document?.invoiceRegistrationNumber;
  const knownName = issuerFromName(canonical?.name);
  const knownRegistration = registration ? `registration:${registration}` : null;
  const givenIssuer = issuerFromName(input.externalIssuer) ?? document?.evidenceIssuerKey;
  const issuerKey =
    !givenIssuer || givenIssuer === knownName
      ? (knownRegistration ?? givenIssuer ?? knownName ?? issuerFromName(document?.partnerName))
      : givenIssuer;
  if (!issuerKey) {
    if (!normalizeEvidenceNumber(input.externalNumber)) return null;
    throw new SettingsError("先方番号を記録するには取引先か採番者を入力してください", {
      field: "externalNumber",
    });
  }
  const use = {
    partnerId,
    issuerKey,
    number,
    reference,
    amount: input.amount,
    payable: input.payable,
  };

  const issuerKeys = [
    ...new Set(
      [
        issuerKey,
        ...(canonical?.name ? [issuerFromName(canonical.name)] : []),
        ...(registration ? [`registration:${registration}`] : []),
      ].filter((key): key is string => key !== null),
    ),
  ];
  return { use, issuerKeys, partnerId };
}

/** Acquire every number lock before any fiscal-year lock, in a stable order. */
export async function lockExternalDocumentNumbers(tx: Tx, inputs: readonly NumberInput[]) {
  const resolved: Awaited<ReturnType<typeof resolveNumberIdentity>>[] = [];
  for (const input of inputs) resolved.push(await resolveNumberIdentity(tx, input));
  const keys = [
    ...new Set(
      resolved.flatMap((identity) =>
        identity
          ? [
              ...identity.issuerKeys.map((key) => `issuer:${key}`),
              ...(identity.partnerId ? [`partner:${identity.partnerId}`] : []),
            ]
          : [],
      ),
    ),
  ].sort();
  for (const key of keys) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`external-document-post:${key}`}))::text`;
  }
}

/** Must precede the fiscal-year lock, and run in the same transaction as the posting. */
export async function prepareExternalDocumentNumber(
  tx: Tx,
  input: NumberInput,
): Promise<NumberPlan | null> {
  const resolved = await resolveNumberIdentity(tx, input);
  if (!resolved) return null;
  const { use, issuerKeys, partnerId } = resolved;
  const { number, reference } = use;
  await lockExternalDocumentNumbers(tx, [input]);
  const identities = [number, ...(reference && reference !== number ? [reference] : [])];
  const aliases = partnerId
    ? (
        await tx.partner.findMany({
          where: { OR: [{ id: partnerId }, { mergedIntoId: partnerId }] },
          select: { id: true },
        })
      ).map(({ id }) => id)
    : [];
  const strict =
    input.payable && partnerId
      ? await tx.externalDocumentNumber.findFirst({
          where: { partnerId: { in: aliases }, number, payable: true, voidedAt: null },
          select: { entry: { select: entrySelect } },
        })
      : null;
  const duplicate =
    strict ??
    (await tx.externalDocumentNumber.findFirst({
      where: {
        voidedAt: null,
        AND: [{ OR: [{ number: { in: identities } }, { reference: { in: identities } }] }],
        OR: [
          { issuerKey: { in: issuerKeys } },
          ...(aliases.length ? [{ partnerId: { in: aliases } }] : []),
        ],
      },
      orderBy: { entry: { entryDate: "asc" } },
      select: { amount: true, entry: { select: entrySelect } },
    }));
  const legacy = duplicate
    ? null
    : await tx.document.findFirst({
        where: {
          status: { not: "voided" },
          OR: [{ evidenceNumber: { in: identities } }, { evidenceReference: { in: identities } }],
          AND: [
            {
              OR: [
                { evidenceIssuerKey: { in: issuerKeys } },
                ...(aliases.length ? [{ partnerId: { in: aliases } }] : []),
              ],
            },
            {
              OR: [
                { payableEntry: { status: "posted" } },
                {
                  links: {
                    some: {
                      OR: [
                        { journalEntry: { status: "posted" } },
                        { walletTransaction: { journalEntry: { status: "posted" } } },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        },
        orderBy: [{ txnDate: "asc" }, { id: "asc" }],
        select: {
          amount: true,
          payableEntry: { select: { ...entrySelect, status: true } },
          links: {
            where: {
              OR: [
                { journalEntry: { status: "posted" } },
                { walletTransaction: { journalEntry: { status: "posted" } } },
              ],
            },
            select: {
              journalEntry: { select: entrySelect },
              walletTransaction: { select: { journalEntry: { select: entrySelect } } },
            },
            take: 1,
          },
        },
      });
  const match =
    duplicate?.entry ??
    (legacy?.payableEntry?.status === "posted" ? legacy.payableEntry : null) ??
    legacy?.links[0]?.journalEntry ??
    legacy?.links[0]?.walletTransaction?.journalEntry;
  if (match) {
    const matchedAmount = duplicate && "amount" in duplicate ? duplicate.amount : legacy?.amount;
    const mismatch = typeof matchedAmount === "bigint" && matchedAmount !== input.amount;
    const day = fromDbDate(match.entryDate).slice(5).replace("-", "/");
    const alreadyPayable = Boolean(
      strict || (input.payable && legacy?.payableEntry?.status === "posted"),
    );
    if (alreadyPayable || !input.duplicateReason) {
      const next = alreadyPayable
        ? "登録済みの取引に証憑を添えるか、支払を消し込んでください"
        : "既存の取引に添えるか、別取引として登録する理由を入力してください";
      throw new SettingsError(
        `同じ先方番号が ${day} に記録済みです。${mismatch ? "金額が違います。訂正・再発行を確認してください。" : ""}${next}`,
        { field: "externalNumber", relatedEntryId: match.id },
      );
    }
  }
  return {
    use,
    duplicateEntryId: match?.id ?? null,
    reason: match ? (input.duplicateReason ?? null) : null,
  };
}

export async function saveExternalDocumentNumber(
  tx: Tx,
  plan: NumberPlan | null,
  entryId: string,
  actor: string,
) {
  if (!plan) return;
  await tx.externalDocumentNumber.create({ data: { ...plan.use, entryId } });
  await appendAuditLog(tx, {
    actor,
    action: "journal_entry.external_number",
    entity: "journal_entry",
    entityId: entryId,
    after: { ...plan.use, duplicateEntryId: plan.duplicateEntryId },
    ...(plan.reason ? { reason: plan.reason } : {}),
  });
}
