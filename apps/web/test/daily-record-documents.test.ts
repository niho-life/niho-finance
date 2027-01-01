import { expect, it } from "vitest";
import {
  hasRecordedLink,
  registrationActions,
} from "../app/(app)/documents/_components/registration-actions";
import type { DocumentLinkEntry } from "@niho-finance/db";

it("有効な仕訳と登録済みの明細だけを記録済みとする", () => {
  const link = (kind: string, status: string) => ({ kind, status }) as DocumentLinkEntry;
  expect(
    hasRecordedLink([link("journal_entry", "voided"), link("wallet_transaction", "pending")]),
  ).toBe(false);
  expect(hasRecordedLink([link("journal_entry", "posted")])).toBe(true);
  expect(hasRecordedLink([link("wallet_transaction", "registered")])).toBe(true);
});

it("受領請求書と領収書の主操作を分け、記録済みの証憑ではどちらも隠す", () => {
  const available = {
    canRegisterEntry: true,
    canRegisterPayable: true,
    readFirst: false,
    recordedPayment: false,
  };
  expect(registrationActions({ ...available, primaryPayable: true })).toEqual({
    entry: false,
    payable: true,
    menuEntry: true,
    menuPayable: false,
  });
  expect(registrationActions({ ...available, primaryPayable: false })).toEqual({
    entry: true,
    payable: false,
    menuEntry: false,
    menuPayable: true,
  });
  expect(
    registrationActions({
      ...available,
      primaryPayable: false,
      canRegisterEntry: false,
      canRegisterPayable: false,
    }),
  ).toEqual({
    entry: false,
    payable: false,
    menuEntry: false,
    menuPayable: false,
  });
  expect(
    registrationActions({ ...available, primaryPayable: false, readFirst: true }).menuEntry,
  ).toBe(true);
  expect(
    registrationActions({ ...available, primaryPayable: false, recordedPayment: true }).menuEntry,
  ).toBe(true);
});
