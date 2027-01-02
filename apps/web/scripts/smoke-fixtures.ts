import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  COMPANY_FEATURES,
  confirmBonusRun,
  confirmPayrollRun,
  createCustomer,
  eraseCustomer,
  createCustomerTask,
  createDeal,
  saveDealOrder,
  saveWorkHours,
  todayInJapan,
  createEmployee,
  createIntegration,
  createInvoiceDraft,
  createRecurringInvoice,
  createServiceContract,
  createLibraryFolder,
  createLibraryDoc,
  createLibrarySheet,
  getPrismaClient,
  issueIntegrationKey,
  issueInvoice,
  issueReceipt,
  listExpenseItems,
  loadBonusDraft,
  loadPayrollDraft,
  markInvoiceSent,
  newId,
  postSimpleEntry,
  publishPayrollDelivery,
  recordInvoicePayment,
  registerDocument,
  registerPayable,
  requestCorrection,
  requestLeave,
  saveExpenseReport,
  saveLaborInsuranceSettings,
  savePayrollSettings,
  setCompanyFeature,
  savePreapprovalRequest,
  saveWorkflowForm,
  saveContract,
  saveWorkflowRequest,
  transitionWorkflowRequest,
  WORKFLOW_TEMPLATES,
  setPayrollDeliveryConsent,
  setDocumentApprovalTypes,
  toDbDate,
} from "@niho-finance/db";
import { seedDatabase } from "../../../packages/db/src/seed";
import { PDFDocument } from "pdf-lib";

export const actors = {
  owner: "owner@example.com",
  accountant: "smoke-accountant@example.com",
  viewer: "smoke-viewer@example.com",
  employee: "smoke-employee@example.com",
} as const;

const payMonth = "2026-12";
const date = "2026-12-07";
const dueDate = "2027-01-31";
const options = { actor: actors.owner };
const entryDate = toDbDate(date);

/** 使う機能 all off: the records of the fixtures stay. */
export async function turnFeaturesOff(booksOff: boolean) {
  const db = getPrismaClient();
  try {
    for (const { key } of COMPANY_FEATURES)
      if (booksOff || key !== "books") await setCompanyFeature(db, key, false, options);
  } finally {
    await db.$disconnect();
  }
}

/** The production seed supplies the chart and a booked fiscal year. Fill detail-page fixtures only. */
export async function prepareSmokeFixtures(storage: string, booksOff: boolean) {
  const db = getPrismaClient();
  try {
    if (booksOff) await seedDatabase(db, { withoutEntries: true });
    const owner = await db.user.findUniqueOrThrow({ where: { email: actors.owner } });
    const wallet = await db.wallet.findFirstOrThrow({ where: { kind: "bank" } });
    const customer = await db.partner.findFirstOrThrow({ where: { kind: "customer" } });
    const vendor = await db.partner.findFirstOrThrow({ where: { kind: "vendor" } });
    const account = async (code: string) =>
      (await db.account.findUniqueOrThrow({ where: { code } })).id;
    const worker = {
      kind: "employee",
      birthDate: "1989-06-01",
      hiredOn: "2026-11-02",
      basePay: "240000",
      commuteAllowance: "2000",
      socialInsured: false,
      employmentInsured: false,
      taxColumn: "kou",
      dependents: "0",
      residentTax: "0",
    };
    const { employee } = await createEmployee(db, { ...worker, name: "架空 従業員" }, options);
    const { employee: officer } = await createEmployee(
      db,
      {
        ...worker,
        name: "架空 退任役員",
        kind: "officer",
        leftOn: "2026-11-30",
      },
      options,
    );
    const { employee: ownerEmployee } = await createEmployee(
      db,
      { ...worker, name: "架空 管理者" },
      options,
    );
    const { employee: accountantEmployee } = await createEmployee(
      db,
      { ...worker, name: "架空 経理担当" },
      options,
    );
    const employees = {
      owner: ownerEmployee.id,
      accountant: accountantEmployee.id,
      employee: employee.id,
      viewer: null,
    };
    await db.user.update({ where: { id: owner.id }, data: { employeeId: employees.owner } });
    for (const role of ["accountant", "viewer", "employee"] as const) {
      await db.user.create({
        data: {
          id: newId(),
          email: actors[role],
          name: `架空 ${role}`,
          role,
          customerAccess: role !== "viewer",
          employeeId: employees[role],
          acceptedAt: entryDate,
        },
      });
    }
    const staff = await db.user.findUniqueOrThrow({ where: { email: actors.employee } });
    await setCompanyFeature(db, "customers", true, options);
    await setCompanyFeature(db, "dealProfit", true, options);
    await setCompanyFeature(db, "hours", true, options);
    const prospect = await createCustomer(
      db,
      {
        kind: "company",
        name: "架空商事",
        assigneeId: staff.id,
        firstRecord: { content: "初回相談" },
      },
      options,
    );
    const duplicate = await createCustomer(
      db,
      { kind: "company", name: "架空商事", phone: "03-1111-2222" },
      options,
    );
    const erased = await createCustomer(db, { kind: "person", name: "架空の利用者" }, options);
    await eraseCustomer(
      db,
      { id: erased.id, expectedRevision: erased.revision, name: erased.name },
      options,
    );
    const deal = await createDeal(
      db,
      prospect.id,
      { title: "架空の案件", assigneeId: staff.id },
      options,
    );
    const dealOrder = await saveDealOrder(
      db,
      deal.id,
      { title: "架空の受注", orderedOn: todayInJapan(), amount: "50000" },
      options,
    );
    const task = await createCustomerTask(
      db,
      prospect.id,
      { dealId: deal.id, assigneeId: staff.id, content: "見積の確認", dueOn: todayInJapan() },
      options,
    );
    const category = await db.workCategory.findFirstOrThrow({ where: { name: "営業" } });
    await saveWorkHours(
      db,
      {
        days: [
          {
            date: todayInJapan(),
            expectedRevision: 0,
            rows: [
              { dealId: deal.id, minutes: 90 },
              { categoryId: category.id, minutes: 30 },
            ],
          },
        ],
      },
      { actor: staff.email },
    );
    const staffActor = { id: staff.id, email: staff.email, role: "employee" as const };

    await savePayrollSettings(
      db,
      {
        kenpoPrefecture: "14",
        employmentInsuranceBusiness: "general",
        proration: "calendar",
        weekdays: [1, 2, 3, 4, 5],
      },
      options,
    );
    // The number turns 年度更新 on.
    await saveLaborInsuranceSettings(
      db,
      {
        laborInsuranceNumber: "0".repeat(14),
        employmentOfficeNumber: "",
        workersCompensationIndustry: "98",
      },
      actors.owner,
    );
    const payroll = await loadPayrollDraft(db, payMonth);
    const salary = await confirmPayrollRun(
      db,
      {
        ...payroll.input,
        paymentDate: date,
        payFromWalletId: wallet.id,
      },
      options,
    );
    const draftBonus = await loadBonusDraft(db, payMonth);
    const bonus = await confirmBonusRun(
      db,
      {
        ...draftBonus.input,
        paymentDate: "2026-12-09",
        title: "架空賞与",
        payFromWalletId: wallet.id,
        items: draftBonus.input.items.map((item) => ({ ...item, bonus: 120_000n })),
      },
      options,
    );
    for (const role of ["owner", "accountant", "employee"] as const) {
      await setPayrollDeliveryConsent(db, employees[role], true, options);
    }
    await publishPayrollDelivery(
      db,
      { kind: "monthly", sourceId: salary.id, at: "now" },
      options,
      entryDate,
    );
    const evidencePdf = await PDFDocument.create();
    evidencePdf.addPage();
    evidencePdf.addPage();
    const evidence = new Uint8Array(await evidencePdf.save());
    const pdfKey = `documents/2026/12/${newId()}.pdf`;
    const file = join(storage, pdfKey);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, evidence);
    const { document } = await registerDocument(
      db,
      {
        storageKey: pdfKey,
        originalName: "架空請求書.pdf",
        kind: "invoice_in",
        source: "upload",
        mime: "application/pdf",
        byteSize: evidence.length,
        sha256: createHash("sha256").update(evidence).digest("hex"),
      },
      options,
    );
    const vendorExpenseAccount = await account("5100");
    await registerPayable(
      db,
      {
        documentId: document.id,
        partnerId: vendor.id,
        invoiceDate: date,
        dueDate,
        amount: "11000",
        accountId: vendorExpenseAccount,
        taxCategoryCode: "purchase_10",
        segmentId: "",
        description: "架空請求",
        walletId: wallet.id,
      },
      options,
    );

    const corporate = await db.segment.findUniqueOrThrow({ where: { code: "corporate" } });
    const related = {
      timing: "later",
      amount: "1100",
      entryDate: date,
      dueDate,
      segmentId: corporate.id,
    } as const;
    const receivable = booksOff
      ? null
      : await postSimpleEntry(
          db,
          {
            ...related,
            type: "income",
            description: "架空売掛",
            taxCategoryCode: "sales_10",
            accountId: await account("4040"),
            partnerId: customer.id,
          },
          options,
        );
    const payable = booksOff
      ? null
      : await postSimpleEntry(
          db,
          {
            ...related,
            type: "expense",
            description: "架空買掛",
            taxCategoryCode: "purchase_10",
            accountId: vendorExpenseAccount,
            partnerId: vendor.id,
          },
          options,
        );
    const sale = booksOff
      ? null
      : await postSimpleEntry(
          db,
          {
            ...related,
            type: "income",
            timing: "settled",
            counterpart: `wallet:${wallet.id}`,
            description: "架空の現金売上",
            taxCategoryCode: "sales_10",
            accountId: await account("4040"),
            partnerId: customer.id,
          },
          options,
        );
    const deposit = newId();
    const withdrawal = newId();
    if (!booksOff)
      await db.walletTransaction.createMany({
        data: [
          {
            id: deposit,
            walletId: wallet.id,
            externalId: deposit,
            txnDate: entryDate,
            amount: 1_100n,
            descriptionRaw: "架空の入金",
          },
          {
            id: withdrawal,
            walletId: wallet.id,
            externalId: withdrawal,
            txnDate: entryDate,
            amount: -11_000n,
            descriptionRaw: "架空の出金",
          },
        ],
      });
    const asset = booksOff
      ? null
      : await db.fixedAsset.create({
          data: {
            id: newId(),
            name: "架空固定資産",
            accountId: await account("1500"),
            acquisitionDate: entryDate,
            inServiceDate: entryDate,
            cost: 240_000n,
            method: "straight_line",
            usefulLifeYears: 5,
          },
        });
    const batch = booksOff
      ? null
      : await db.importBatch.create({
          data: {
            id: newId(),
            walletId: wallet.id,
            source: "csv",
            originalName: "架空明細.csv",
            executedBy: actors.owner,
          },
        });
    await db.partner.update({ where: { id: vendor.id }, data: { isIndividual: true } });
    const contract = await createServiceContract(
      db,
      {
        partnerId: vendor.id,
        contractDocumentId: document.id,
        work: "架空の定期業務",
        startsOn: date,
        endsOn: "2027-02-28",
        rate: "11000",
        feeKind: "creative",
        dueDay: 25,
      },
      actors.owner,
    );

    const lines = [
      { name: "架空の商品", quantity: "1", unitPrice: "10000", taxCategoryCode: "sales_10" },
    ];
    const values = {
      partnerId: customer.id,
      issueDate: date,
      dueDate,
      title: "架空書類",
      lines,
      pricesIncludeTax: false,
    };
    const invoice = await createInvoiceDraft(db, { ...values, docType: "invoice" }, options);
    const editInvoice = await createInvoiceDraft(db, { ...values, docType: "invoice" }, options);
    const issued = await issueInvoice(db, invoice.id, options);
    await recordInvoicePayment(
      db,
      issued.id,
      { paidOn: date, walletId: wallet.id, amount: "11000", fee: "0", walletTransactionId: "" },
      options,
    );
    const receipt = await issueReceipt(
      db,
      issued.id,
      { issueDate: date, proviso: "架空の商品代" },
      { ...options, today: date },
    );
    const orderDraft = await createInvoiceDraft(
      db,
      {
        ...values,
        docType: "purchase_order",
        partnerId: vendor.id,
      },
      options,
    );
    const order = await issueInvoice(db, orderDraft.id, options);
    await markInvoiceSent(db, order.id, { sentTo: "", mailSubject: "" }, options);
    const recurring = await createRecurringInvoice(
      db,
      {
        name: "架空の定期請求",
        partnerId: customer.id,
        title: "架空の定期請求",
        pricesIncludeTax: false,
        lines,
        frequency: "monthly",
        issueDay: "25",
        targetMonthOffset: "0",
        dueMonths: "1",
        dueDay: "31",
        startDate: "2026-12-01",
        endDate: "",
      },
      options,
    );

    const item = (await listExpenseItems(db)).find((row) => row.transportDefault);
    if (!item) throw new Error("煙テストの経費項目が見つかりません。");
    const expense = await saveExpenseReport(
      db,
      {
        title: "架空立替",
        lines: [{ itemId: item.id, amount: "1200", description: "架空交通費", spentOn: date }],
      },
      staffActor,
    );
    const request = await db.paymentRequest.create({
      data: {
        id: newId(),
        claimantId: staff.id,
        documentId: document.id,
        history: [],
        description: "架空支払申請",
      },
    });
    for (const { key } of COMPANY_FEATURES) await setCompanyFeature(db, key, true, options);
    const correction = await requestCorrection(db, {
      employeeId: employee.id,
      actor: staffActor,
      workDate: date,
      expectedRevision: 0,
      after: { start: null, end: null, breaks: [] },
      reason: "架空の修正",
    });
    const leave = await requestLeave(db, staffActor, employee.id, {
      kind: "swap",
      startsOn: "2026-12-08",
      workOn: "2026-12-13",
    });
    await setCompanyFeature(db, "library", true, options);
    const library = await createLibraryFolder(db, owner, { parentId: null, name: "架空の資料" });
    await createLibraryDoc(db, owner, {
      parentId: library.id,
      name: "架空の議事録",
      template: "minutes",
    });
    await createLibrarySheet(db, owner, { parentId: library.id, name: "架空の表" });
    await setCompanyFeature(db, "contracts", true, options);
    const agreement = await saveContract(
      db,
      null,
      { title: "架空の契約", partnerId: vendor.id, renewal: "open", assigneeId: staff.id },
      owner,
      { documentIds: [], today: todayInJapan() },
    );
    await setCompanyFeature(db, "workflow", true, options);
    const form = await saveWorkflowForm(
      db,
      null,
      { ...WORKFLOW_TEMPLATES[3]!.input, accountantVisible: true },
      options,
    );
    const workflow = await saveWorkflowRequest(
      db,
      null,
      {
        formId: form.id,
        title: "架空の申請",
        values: { date, place: "自宅", contact: "架空の連絡先" },
      },
      staffActor,
    );
    await transitionWorkflowRequest(db, workflow.id, "submit", "", staffActor, workflow.revision);
    const preapproval = await savePreapprovalRequest(
      db,
      null,
      {
        title: "架空事前申請",
        purpose: "架空出張",
        plannedOn: date,
        estimatedAmount: "15000",
        method: "reimbursement",
      },
      staffActor,
    );
    await setDocumentApprovalTypes(db, ["quote"], actors.owner);
    const integration = await createIntegration(
      db,
      { name: "架空の基幹システム", scopes: ["partners:read"] },
      options,
    );
    await issueIntegrationKey(db, integration, options);
    const personalDetail = async (role: "owner" | "accountant" | "employee") => {
      const requester = await db.user.findUniqueOrThrow({ where: { email: actors[role] } });
      const delivery = await db.payrollDelivery.findFirstOrThrow({
        where: { employeeId: employees[role], sourceId: salary.id },
      });
      const issueDraft = await createInvoiceDraft(db, { ...values, docType: "quote" }, options);
      const issueRequest = await db.documentIssueApproval.create({
        data: {
          id: newId(),
          docType: "quote",
          invoiceId: issueDraft.id,
          title: "架空見積承認",
          issueDate: entryDate,
          requestedById: requester.id,
        },
      });
      return { delivery: delivery.id, issueRequest: issueRequest.id };
    };
    const personal = {
      owner: await personalDetail("owner"),
      accountant: await personalDetail("accountant"),
      employee: await personalDetail("employee"),
    };
    if (!booksOff && (!payable?.openTradeId || !receivable?.openTradeId))
      throw new Error("未決済の取引を登録できませんでした。");

    return {
      asset: asset?.id ?? newId(),
      batch: batch?.id ?? newId(),
      bonus: bonus.id,
      contract,
      correction: correction.id,
      deposit,
      document: document.id,
      editInvoice: editInvoice.id,
      staff: staff.id,
      employee: employee.id,
      entry: receivable?.id ?? newId(),
      expense,
      integration,
      invoice: invoice.id,
      leave: leave.id,
      officer: officer.id,
      order: order.id,
      prospect: prospect.id,
      deal: deal.id,
      dealOrder: dealOrder.id,
      duplicate: duplicate.id,
      erased: erased.id,
      task: task.id,
      partner: customer.id,
      payable: payable?.openTradeId ?? newId(),
      personal,
      workflow: workflow.id,
      agreement: agreement.id,
      library: library.id,
      form: form.id,
      preapproval: preapproval.id,
      receipt: receipt.id,
      receivable: receivable?.openTradeId ?? newId(),
      recurring: recurring.id,
      request: request.id,
      salary: salary.id,
      sale: sale?.id ?? newId(),
      wallet: wallet.id,
      withdrawal,
      year: payMonth.slice(0, 4),
    };
  } finally {
    await db.$disconnect();
  }
}
