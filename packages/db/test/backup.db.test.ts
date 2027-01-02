import { maskedDestination, sealChatDestination } from "../src/chat-transport";
import { randomBytes } from "node:crypto";
import { sealTokens } from "@niho-finance/importers";
import type { PrismaClient } from "../src/prisma";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Wallet } from "../src/prisma";
import {
  BACKUP_TABLES,
  addLibraryImage,
  createLibraryDoc,
  requestLibraryConfirmation,
  confirmLibraryItem,
  endLibraryConfirmation,
  endLibraryEdit,
  reserveLibraryUpload,
  saveLibraryBody,
  setCompanyFeature,
  startLibraryEdit,
  newId,
  saveBranding,
  getBranding,
  logoHash,
  DEFAULT_BRAND_COLOR,
  createEmployee,
  connectBankAccount,
  exportBackup,
  exportBackupSnapshot,
  getBankLink,
  restoreBackupSnapshot,
  saveBankAuthorization,
  syncAllBankWallets,
  trialBalancesForBackup,
  type BackupSnapshot,
} from "../src";
import { ACCOUNT_ID, ACCOUNT_LABEL, FakeBankApi } from "./support/bank-api";
import { hasTestDatabase } from "./support/database";
import { restoreTestPrisma, testPrisma } from "./support/prisma";

/** What the export files hold: the JSON text read back. */
function roundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Export of the seeded test database, restored into the migrated-only restore database
 * (`<test db>_restore`, not shared with the setup wizard test). One test builds on the previous.
 */
/** An imported CSV kept as bytes (`import_batch.file_bytes`, S4): written as base64. */
const BYTES_BATCH_ID = "01JBACKUPBYTESTEST00000000";
const BRAND_LOGO =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const CSV_TEXT = "日付,金額\n2026-11-20,1000\n";
/** Fictional sealed tokens and bank account of a connected wallet: never in an export. */
const SEALED_TOKENS = sealTokens(
  {
    accessToken: "fake-access",
    refreshToken: "fake-refresh",
    accessTokenExpiresAt: "2026-12-30T00:00:00.000Z",
    scope: "openid offline_access private:account",
  },
  randomBytes(32).toString("base64"),
);
const BANK_ACCOUNT_ID = "301019999996";

describe.skipIf(!hasTestDatabase)("backup export and restore", () => {
  let source: PrismaClient;
  let target: PrismaClient;
  let snapshot: BackupSnapshot;
  let chatCompany: string;
  let createdPayrollSettings = false;
  let attendanceEmployee: string;
  /** A bank wallet of the seeded book, connected to the bank API for these tests. */
  let bankWallet: Wallet;

  beforeAll(async () => {
    source = testPrisma();
    target = restoreTestPrisma();
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({
        active: "test",
        keys: { test: randomBytes(32).toString("base64url") },
      }),
    );
    chatCompany = (await source.company.findFirstOrThrow()).id;
    const form = new FormData();
    form.set("service", "chatwork");
    form.set("destination", "fictional-secret-token");
    form.set("room", "17");
    await source.chatSettings.create({
      data: {
        companyId: chatCompany,
        destination: sealChatDestination(chatCompany, form),
        categories: ["failure"],
      },
    });
    if (!(await source.payrollSettings.findUnique({ where: { id: 1 } }))) {
      await source.payrollSettings.create({
        data: { id: 1, proration: "workdays", weekdays: [1, 3, 5] },
      });
      createdPayrollSettings = true;
    }
    attendanceEmployee = (
      await createEmployee(
        source,
        {
          name: "架空 勤怠",
          kind: "employee",
          birthDate: "1990-09-05",
          basePay: "260000",
          payType: "hourly",
          unitPay: 1200n,
          dailyWorkMinutes: 480,
          commuteDaily: true,
          commuteAllowance: "0",
          socialInsured: false,
          employmentInsured: false,
          taxColumn: "kou",
          dependents: "0",
          residentTax: "0",
        },
        { actor: "tester@example.com", today: "2026-12-01" },
      )
    ).employee.id;
    await source.employee.create({
      data: {
        id: "legacy-monthly",
        name: "架空 月給",
        kind: "employee",
        birthDate: new Date("1990-01-01"),
        basePay: 200000n,
        socialInsured: false,
        employmentInsured: false,
        taxColumn: "kou",
        isActive: false,
      },
    });
    const attendance = {
      employeeId: attendanceEmployee,
      scheduledDays: 20,
      attendedDays: 19.5,
      absentDays: 0,
      paidLeaveDays: 0.5,
      paidLeaveMinutes: 30,
      workedMinutes: 9600,
      withinMinutes: 30,
      nightMinutes: 0,
      holidayMinutes: 0,
      over60Minutes: 0,
      overtimeMinutes: 0,
      latenessMinutes: 0,
      averageWorkMinutes: 9600,
    };
    const owner = await source.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
    await source.attendanceDay.create({
      data: {
        employeeId: attendanceEmployee,
        workDate: new Date("2026-11-02"),
        leave: "half_paid_leave",
        breaks: [],
        source: "entry",
        updatedBy: owner.id,
      },
    });
    await source.leaveGrant.create({
      data: {
        id: "leave-backup",
        employeeId: attendanceEmployee,
        baseOn: new Date("2026-04-01"),
        days: 10.5,
        statutoryDays: 10,
        openingUsed: 0.5,
        expiresOn: new Date("2028-03-31"),
        source: "opening",
        createdBy: owner.id,
      },
    });
    await source.attendanceClosing.create({
      data: {
        employeeId: attendanceEmployee,
        month: "2026-10",
        payMonth: "2026-11",
        startsOn: new Date("2026-10-01"),
        endsOn: new Date("2026-10-31"),
        closedBy: owner.id,
        applied: true,
        nextDayType: "legal_holiday",
        overtimeExempt: false,
        summary: { scheduledOvertimeMinutes: 60 },
        days: [],
      },
    });
    await source.attendanceSummary.createMany({
      data: [
        {
          ...attendance,
          payMonth: "2026-11",
          source: "closing",
          overtimeMinutes: 120,
          scheduledOvertimeMinutes: 60,
        },
        {
          ...attendance,
          payMonth: "2026-12",
          attendedDays: 20,
          paidLeaveDays: 0,
          paidLeaveMinutes: 0,
          workedMinutes: null,
          withinMinutes: 0,
        },
      ],
    });
    const wallet = await source.wallet.findFirstOrThrow({ orderBy: { id: "asc" } });
    await source.importBatch.create({
      data: {
        id: BYTES_BATCH_ID,
        walletId: wallet.id,
        source: "csv",
        originalName: "fictional.csv",
        fileBytes: Buffer.from(CSV_TEXT, "utf8"),
        executedBy: "tester@example.com",
      },
    });
    bankWallet = await source.wallet.findFirstOrThrow({
      where: { kind: "bank", isActive: true, bankApiStatus: null },
      orderBy: { id: "asc" },
    });
    await source.wallet.update({
      where: { id: bankWallet.id },
      data: {
        bankApiEnv: "stg",
        bankApiStatus: "connected",
        bankApiAccountId: BANK_ACCOUNT_ID,
        bankApiAccountLabel: ACCOUNT_LABEL,
        bankApiTokens: SEALED_TOKENS,
      },
    });
  });

  // The test database is shared by the files: take the batch and the connection out again.
  afterAll(async () => {
    vi.unstubAllEnvs();
    await saveBranding(
      source,
      { brandName: "", brandColor: DEFAULT_BRAND_COLOR, brandLogo: null },
      { actor: "owner@example.test" },
    );
    await source.chatSettings.delete({ where: { companyId: chatCompany } });
    if (bankWallet) {
      const { bankApiEnv, bankApiStatus, bankApiAccountId, bankApiAccountLabel, bankApiTokens } =
        bankWallet;
      await source.wallet.update({
        where: { id: bankWallet.id },
        data: { bankApiEnv, bankApiStatus, bankApiAccountId, bankApiAccountLabel, bankApiTokens },
      });
    }
    await source?.importBatch.deleteMany({ where: { id: BYTES_BATCH_ID } });
    await source.attendanceDay.deleteMany({ where: { employeeId: attendanceEmployee } });
    await source.leaveGrant.deleteMany({ where: { employeeId: attendanceEmployee } });
    await source.attendanceClosing.deleteMany({ where: { employeeId: attendanceEmployee } });
    await source.attendanceSummary.deleteMany({ where: { employeeId: attendanceEmployee } });
    await source.employee.update({ where: { id: attendanceEmployee }, data: { isActive: false } });
    if (createdPayrollSettings) await source.payrollSettings.delete({ where: { id: 1 } });
  });

  it("exports every table with JSON-safe values and the applied migration", async () => {
    await saveBranding(
      source,
      {
        brandName: "架空の勤怠",
        brandColor: "#124080",
        brandLogo: BRAND_LOGO,
      },
      { actor: "owner@example.test" },
    );
    const exported = await exportBackup(source, { now: new Date("2026-11-20T18:00:00.000Z") });
    snapshot = roundTrip(exported.snapshot);
    expect(snapshot.format).toBe("niho-finance-snapshot");
    expect(snapshot.exportedAt).toBe("2026-11-20T18:00:00.000Z");
    expect(snapshot.migration).toMatch(/^\d{14}_/);
    expect(Object.keys(snapshot.tables)).toEqual(BACKUP_TABLES.map((entry) => entry.table));
    for (const table of [
      "workflow_form",
      "workflow_request",
      "workflow_step",
      "workflow_attachment",
      "library_item",
      "library_link",
      "library_version",
      "library_body",
      "library_image",
      "library_confirmation_request",
      "library_confirmation_target",
      "library_confirmation",
      "library_comment",
      "library_member",
      "library_pending",
      "calendar_feed",
      "contract",
      "contract_document",
    ])
      expect(snapshot.tables[table]).toBeDefined();
    const line = snapshot.tables.journal_line?.[0];
    expect(typeof line?.amount).toBe("string");
    expect(line).toHaveProperty("journal_entry_id");
    expect(snapshot.tables.company?.[0]?.founded_on).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
    expect(exported.trialBalances.length).toBe(await source.fiscalYear.count());
    expect(exported.extra).toBeUndefined();
    const batch = snapshot.tables.import_batch?.find((row) => row.id === BYTES_BATCH_ID);
    expect(batch?.file_bytes).toBe(Buffer.from(CSV_TEXT, "utf8").toString("base64"));
  });

  it("leaves the bank API's tokens and account ID out of the export", () => {
    const rows = snapshot.tables.wallet ?? [];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toMatchObject({ bank_api_tokens: null, bank_api_account_id: null });
    }
    // The rest of the connection is there as it was.
    expect(rows.find((row) => row.id === bankWallet.id)).toMatchObject({
      name: bankWallet.name,
      bank_api_env: "stg",
      bank_api_status: "connected",
      bank_api_account_label: ACCOUNT_LABEL,
    });
    const text = JSON.stringify(snapshot);
    expect(text).not.toContain("fictional-secret-token");
    expect(text).not.toContain(SEALED_TOKENS);
    expect(text).not.toContain(BANK_ACCOUNT_ID);
  });

  it("reads the extra source in the same view as the snapshot", async () => {
    const exported = await exportBackup(source, {
      extra: async (tx) => tx.journalEntry.count(),
    });
    expect(exported.extra).toBe(exported.snapshot.tables.journal_entry?.length);
  });

  it("restores into an empty database with the same rows and trial balances", async () => {
    const legacy = roundTrip(snapshot);
    const old = legacy.tables.attendance_summary!.find(
      (row) => row.employee_id === attendanceEmployee && row.pay_month === "2026-12",
    )!;
    delete old.scheduled_overtime_minutes;
    for (const key of ["scheduled_days", "attended_days", "absent_days"])
      old[key] = Number(old[key]);
    for (const key of ["paid_leave_days", "paid_leave_minutes", "within_minutes", "worked_minutes"])
      delete old[key];
    const monthly = legacy.tables.employee!.find((row) => row.id === "legacy-monthly")!;
    for (const key of ["pay_type", "unit_pay", "daily_work_minutes", "commute_daily"])
      delete monthly[key];
    // The only migrated, empty restore database is shared inside this file.
    // Export the profit rows from a rolled-back fixture so the seeded book stays clean.
    const dealId = newId();
    const storageKey = "library/2027/01/" + newId();
    const staffId = newId();
    const rollback = new Error("rollback profit fixture");
    await expect(
      source.$transaction(
        async (tx) => {
          const user = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
          await setCompanyFeature(tx, "library", true, { actor: user.email });
          const { id: itemId } = await createLibraryDoc(tx, user, {
            parentId: null,
            name: "架空の資料",
            template: "blank",
          });
          await reserveLibraryUpload(tx, user, storageKey, { imageFor: itemId });
          const image = await addLibraryImage(tx, user, {
            imageFor: itemId,
            file: { storageKey, mime: "image/png", byteSize: 100, sha256: "a".repeat(64) },
          });
          const body = {
            type: "doc",
            content: [{ type: "image", attrs: { id: image.id, alt: "写真" } }],
          };
          await startLibraryEdit(tx, user, itemId, { key: "tab" });
          await saveLibraryBody(tx, user, itemId, { key: "tab", seq: 0, body });
          await endLibraryEdit(tx, user, itemId, { key: "tab" });
          const staff = await tx.user.create({
            data: {
              id: staffId,
              role: "employee",
              email: staffId + "@example.invalid",
              acceptedAt: new Date(),
            },
          });
          const item = await tx.libraryItem.findUniqueOrThrow({ where: { id: itemId } });
          await requestLibraryConfirmation(tx, user, {
            itemId,
            revision: item.revision,
            audience: "selected",
            userIds: [staffId],
            dueOn: null,
          });
          await confirmLibraryItem(tx, staff, { itemId, versionId: item.currentVersionId });
          await endLibraryConfirmation(tx, user, { itemId });
          const customerId = newId();
          const stageId = newId();
          const createdById = user.id;
          await tx.customer.create({
            data: {
              id: customerId,
              name: "架空の取引先",
              kind: "company",
              searchText: "架空の取引先",
              createdById,
            },
          });
          await tx.dealStage.create({
            data: { id: stageId, name: "架空の商談", kind: "open", position: 80 },
          });
          await tx.deal.create({
            data: { id: dealId, customerId, stageId, title: "架空の制作", createdById },
          });
          await tx.libraryLink.create({
            data: { id: newId(), itemId, dealId, createdById },
          });
          const entry = await tx.journalEntry.findFirstOrThrow();
          const date = new Date("2026-12-01");
          const common = { dealId, createdById };
          await tx.dealOrder.create({
            data: { ...common, id: newId(), orderedOn: date, title: "架空の受注", amount: 12000n },
          });
          await tx.dealItem.create({
            data: {
              ...common,
              id: newId(),
              occurredOn: date,
              kind: "cost",
              description: "架空の費用",
              amount: 1000n,
            },
          });
          const categoryId = newId();
          await tx.workCategory.create({ data: { id: categoryId, name: "架空業務", position: 5 } });
          await tx.workHourDay.create({ data: { userId: user.id, workDate: date, revision: 3 } });
          await tx.workHour.create({
            data: { id: newId(), userId: user.id, workDate: date, dealId, minutes: 90 },
          });
          await tx.hourRate.create({
            data: { id: newId(), createdById, fromMonth: date, amount: 2500n },
          });
          await tx.dealHours.create({ data: { ...common, isOpen: true, plannedMinutes: 480 } });
          await tx.dealFee.create({
            data: { ...common, rateBp: 325, baseName: "手数料", startOn: date },
          });
          await tx.dealFeeResult.create({
            data: {
              ...common,
              id: newId(),
              occurredOn: date,
              externalId: "case-1",
              baseAmount: 1234n,
            },
          });
          await tx.dealPlan.create({ data: { ...common, plannedCost: 2000n } });
          await tx.dealLink.create({
            data: {
              ...common,
              id: newId(),
              journalEntryId: entry.id,
              amount: 500n,
              basisAmount: 1000n,
            },
          });
          const fixture = roundTrip(await exportBackupSnapshot(tx));
          for (const name of [
            "library_item",
            "library_link",
            "library_body",
            "library_version",
            "library_image",
            "library_confirmation_request",
            "library_confirmation_target",
            "library_confirmation",
            "app_user",
            "customer",
            "deal_stage",
            "deal",
            "deal_order",
            "deal_item",
            "deal_plan",
            "deal_fee",
            "deal_fee_result",
            "deal_hours",
            "work_hour",
            "work_hour_day",
            "work_category",
            "hour_rate",
            "deal_link",
          ]) {
            legacy.tables[name] = fixture.tables[name]!;
            snapshot.tables[name] = fixture.tables[name]!;
          }
          throw rollback;
        },
        { timeout: 30000 },
      ),
    ).rejects.toBe(rollback);
    const previous = await target.changeCursor.findUniqueOrThrow({ where: { id: 1 } });
    const result = await restoreBackupSnapshot(target, legacy);
    const image = await target.libraryImage.findFirstOrThrow({ where: { storageKey } });
    expect(await target.libraryLink.findFirstOrThrow({ where: { dealId } })).toMatchObject({
      itemId: image.itemId,
    });
    const request = await target.libraryConfirmationRequest.findFirstOrThrow({
      where: { itemId: image.itemId },
      include: { targets: true, confirmations: true },
    });
    expect(request).toMatchObject({
      remaining: [],
      targets: [{ userId: staffId }],
      confirmations: [{ userId: staffId, versionId: request.versionId }],
    });
    const body = await target.libraryBody.findUniqueOrThrow({ where: { itemId: image.itemId } });
    expect(body.body).toEqual({
      type: "doc",
      content: [{ type: "image", attrs: { id: image.id, alt: "写真" } }],
    });
    expect(
      await target.libraryVersion.findMany({
        where: { itemId: image.itemId },
        orderBy: { no: "asc" },
      }),
    ).toMatchObject([
      { no: 1, body: { type: "doc", content: [{ type: "paragraph", content: [] }] } },
      { no: 2, body: body.body },
    ]);
    expect(
      await target.deal.findUniqueOrThrow({
        where: { id: dealId },
        include: {
          workHours: true,
          dealHours: true,
          dealPlan: true,
          dealFee: true,
          dealFeeResults: true,
          dealItems: true,
          dealOrders: true,
          dealLinks: true,
        },
      }),
    ).toMatchObject({
      workHours: [{ minutes: 90 }],
      dealHours: { isOpen: true, plannedMinutes: 480 },
      dealPlan: { plannedCost: 2000n },
      dealFee: { rateBp: 325 },
      dealFeeResults: [{ baseAmount: 1234n }],
      dealOrders: [{ amount: 12000n }],
      dealItems: [{ amount: 1000n }],
      dealLinks: [{ amount: 500n, basisAmount: 1000n }],
    });
    expect(await getBranding(target)).toEqual(await getBranding(source));
    expect(await getBranding(target)).toMatchObject({
      name: "架空の勤怠",
      color: "#124080",
      logo: "/branding/logo?v=" + logoHash(BRAND_LOGO),
    });
    expect(snapshot.tables.company?.[0]?.brand_logo).toBe(BRAND_LOGO);
    const audit = await source.auditLog.findFirstOrThrow({
      where: { action: "company.branding" },
      orderBy: { at: "desc" },
    });
    expect(audit).toMatchObject({
      actor: "owner@example.test",
      after: { brandColor: "#124080", logoSha256: logoHash(BRAND_LOGO) },
    });
    expect(JSON.stringify(audit)).not.toContain("iVBOR");
    const current = await target.changeCursor.findUniqueOrThrow({ where: { id: 1 } });
    expect(current.generation).not.toBe(previous.generation);
    expect(await target.changeEvent.count()).toBe(0);
    expect(
      await target.expenseItem.findMany({
        select: { id: true, unitPriceTenths: true, bookOnlyReason: true },
        orderBy: { id: "asc" },
      }),
    ).toEqual(
      await source.expenseItem.findMany({
        select: { id: true, unitPriceTenths: true, bookOnlyReason: true },
        orderBy: { id: "asc" },
      }),
    );
    expect(
      await target.attendanceDay.findFirstOrThrow({ where: { employeeId: attendanceEmployee } }),
    ).toMatchObject({ leave: "half_paid_leave" });
    expect(
      await target.leaveGrant.findUniqueOrThrow({ where: { id: "leave-backup" } }),
    ).toMatchObject({ days: 10.5, openingUsed: 0.5, statutoryDays: 10 });
    expect(
      await target.employee.findUniqueOrThrow({ where: { id: attendanceEmployee } }),
    ).toMatchObject({
      payType: "hourly",
      unitPay: 1200n,
      dailyWorkMinutes: 480,
      commuteDaily: true,
    });
    expect(
      await target.employee.findUniqueOrThrow({ where: { id: "legacy-monthly" } }),
    ).toMatchObject({
      payType: "monthly",
      unitPay: null,
      dailyWorkMinutes: null,
      commuteDaily: false,
    });
    expect(
      (
        await target.attendanceSummary.findUniqueOrThrow({
          where: { payMonth_employeeId: { employeeId: attendanceEmployee, payMonth: "2026-11" } },
        })
      ).attendedDays.toString(),
    ).toBe("19.5");
    expect(
      await target.attendanceSummary.findUniqueOrThrow({
        where: { payMonth_employeeId: { employeeId: attendanceEmployee, payMonth: "2026-11" } },
      }),
    ).toMatchObject({ scheduledOvertimeMinutes: 60 });
    expect(
      await target.attendanceSummary.findUniqueOrThrow({
        where: { payMonth_employeeId: { employeeId: attendanceEmployee, payMonth: "2026-12" } },
      }),
    ).toMatchObject({ scheduledOvertimeMinutes: 0 });
    expect(
      await target.attendanceClosing.findFirstOrThrow({
        where: { employeeId: attendanceEmployee },
      }),
    ).toMatchObject({
      nextDayType: "legal_holiday",
      overtimeExempt: false,
      summary: { scheduledOvertimeMinutes: 60 },
    });
    for (const { table, model } of BACKUP_TABLES) {
      const delegate = (target as unknown as Record<string, { count(): Promise<number> }>)[
        `${model.charAt(0).toLowerCase()}${model.slice(1)}`
      ];
      expect(result.tables[table], table).toBe(snapshot.tables[table]?.length);
      expect(await delegate?.count(), table).toBe(snapshot.tables[table]?.length);
    }
    expect(await target.auditLog.count()).toBe(await source.auditLog.count());
    expect(await target.payrollSettings.findUnique({ where: { id: 1 } })).toEqual(
      await source.payrollSettings.findUnique({ where: { id: 1 } }),
    );
    const batch = await target.importBatch.findUniqueOrThrow({ where: { id: BYTES_BATCH_ID } });
    expect(Buffer.from(batch.fileBytes ?? new Uint8Array()).toString("utf8")).toBe(CSV_TEXT);
    expect(await target.journalEntry.count({ where: { status: "voided" } })).toBeGreaterThan(0);
    expect(await trialBalancesForBackup(target)).toEqual(
      roundTrip(await trialBalancesForBackup(source)),
    );
    // Every row and column comes back as it was (IDs, timestamps, voids and links included),
    // except that a bank API connection needs reconnecting.
    const again = roundTrip(await exportBackupSnapshot(target));
    const wallets = (tables: BackupSnapshot["tables"]) =>
      (tables.wallet ?? []).map((row) =>
        row.bank_api_status === null
          ? row
          : { ...row, bank_api_status: "", bank_api_error: "", updated_at: "" },
      );
    const restored = await target.chatSettings.findUniqueOrThrow({
      where: { companyId: chatCompany },
    });
    expect(restored.stoppedAt).toBeInstanceOf(Date);
    expect(maskedDestination(chatCompany, restored.destination!)).toEqual({
      service: "chatwork",
      suffix: "oken",
      room: "17",
    });
    expect({ ...again.tables, wallet: wallets(again.tables) }).toEqual({
      ...snapshot.tables,
      chat_settings: snapshot.tables.chat_settings?.map((row) => ({
        ...row,
        stopped_at: restored.stoppedAt?.toISOString(),
      })),
      wallet: wallets(snapshot.tables),
    });
  });

  it("brings a bank API connection back as 再接続が必要, up to choosing the account again", async () => {
    const walletId = bankWallet.id;
    const reason = "バックアップから復元しました。再接続して、銀行の口座を選び直してください";
    expect(await getBankLink(target, walletId)).toMatchObject({
      status: "reauth_required",
      accountLabel: ACCOUNT_LABEL,
      error: reason,
    });
    // The daily job says so too, without calling the bank.
    const api = new FakeBankApi({ balance: 0n });
    const actor = "restore@example.com";
    const outcomes = await syncAllBankWallets(target, { actor, apiFor: () => api });
    expect(outcomes.find((outcome) => outcome.walletId === walletId)?.error).toBe(reason);
    expect(api.calls).toEqual([]);

    // 再接続 leads to 口座の選択, and from there to a connection that syncs.
    await saveBankAuthorization(target, { walletId, env: "sunabar", tokens: null }, { actor });
    expect(await getBankLink(target, walletId)).toMatchObject({
      status: "authorized",
      error: null,
    });
    const connected = await connectBankAccount(
      target,
      { walletId, accountId: ACCOUNT_ID },
      { actor, api },
    );
    expect(connected.error).toBeNull();
    expect(await getBankLink(target, walletId)).toMatchObject({ status: "connected" });
  });

  it("keeps the ledger guards in force on the restored book", async () => {
    const line = await target.journalLine.findFirstOrThrow();
    await expect(
      target.journalLine.update({ where: { id: line.id }, data: { description: "changed" } }),
    ).rejects.toThrow(/ledger guard/);
    const entry = await target.journalEntry.findFirstOrThrow({ where: { status: "posted" } });
    await expect(
      target.journalEntry.update({ where: { id: entry.id }, data: { description: "changed" } }),
    ).rejects.toThrow(/ledger guard/);
  });

  it("refuses to restore into a database that is not empty", async () => {
    await expect(restoreBackupSnapshot(target, snapshot)).rejects.toThrow(/空ではありません/);
    await expect(restoreBackupSnapshot(source, snapshot)).rejects.toThrow(/空ではありません/);
  });

  it("refuses a file that is not a snapshot or has columns the schema lacks", async () => {
    await expect(
      restoreBackupSnapshot(target, { ...snapshot, format: "other" } as unknown as BackupSnapshot),
    ).rejects.toThrow(/スナップショットではありません/);
    const extraColumn = roundTrip(snapshot);
    const company = extraColumn.tables.company?.[0];
    if (company) company.removed_column = "x";
    await expect(restoreBackupSnapshot(target, extraColumn)).rejects.toThrow(/removed_column/);
  });
});
