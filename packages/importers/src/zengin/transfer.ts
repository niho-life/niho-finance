import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";

export const ZENGIN_TRANSFER_KINDS = ["general", "payroll", "bonus"] as const;
export type ZenginTransferKind = (typeof ZENGIN_TRANSFER_KINDS)[number];
export type ZenginAccountType = "ordinary" | "checking" | "savings";

export interface ZenginAccount {
  bankCode: string;
  bankKana?: string;
  branchCode: string;
  branchKana?: string;
  accountType: ZenginAccountType;
  accountNumber: string;
  holderKana: string;
}

export interface ZenginSender extends ZenginAccount {
  clientCode: string;
}

export interface ZenginTransfer {
  recipient: ZenginAccount;
  amount: bigint;
}

const CODES = { general: "21", payroll: "11", bonus: "12" };
const ACCOUNT_TYPES = { ordinary: "1", checking: "2", savings: "4" };

function digits(value: string, width: number, label: string): string {
  if (!/^\d+$/.test(value) || value.length !== width)
    throw new RangeError(`${label}は半角数字 ${width} 桁で入力してください`);
  return value;
}

function number(value: bigint, width: number): string {
  const amount = value.toString();
  if (value < 0n || amount.length > width)
    throw new RangeError("振込の金額・件数が全銀形式の上限を超えています");
  return amount.padStart(width, "0");
}

function name(value: string, width: number, label = "口座名義"): string {
  if (!/^[0-9A-Z .()\-ｦ-ﾟ]+$/.test(value) || value.length > width) {
    throw new RangeError(`${label}は全銀形式の半角 ${width} 文字以内で入力してください`);
  }
  return value.padEnd(width);
}

function bankFields(account: ZenginAccount): string {
  return (
    digits(account.bankCode, 4, "金融機関コード") +
    (account.bankKana ? name(account.bankKana, 15, "金融機関名") : " ".repeat(15)) +
    digits(account.branchCode, 3, "支店コード") +
    (account.branchKana ? name(account.branchKana, 15, "支店名") : " ".repeat(15))
  );
}

function encodeRecord(record: string): Buffer {
  if (record.length !== 120) throw new RangeError("全銀形式のレコードは 120 バイトです");
  const bytes = Buffer.alloc(122);
  for (let index = 0; index < 120; index += 1) {
    const code = record.charCodeAt(index);
    bytes[index] = code <= 0x7f ? code : code - 0xff61 + 0xa1;
  }
  bytes[120] = 0x0d;
  bytes[121] = 0x0a;
  return bytes;
}

export function writeZenginTransfer(input: {
  kind: ZenginTransferKind;
  transferDate: CalendarDate;
  sender: ZenginSender;
  transfers: readonly ZenginTransfer[];
}): Buffer {
  const { kind, sender, transferDate, transfers } = input;
  if (!isCalendarDate(transferDate)) throw new RangeError("振込指定日を入力してください");
  if (!transfers.length) throw new RangeError("振込先を選んでください");
  if (sender.accountType === "savings")
    throw new RangeError("振込元は普通・当座口座を選んでください");
  const header =
    "1" +
    CODES[kind] +
    "0" +
    digits(sender.clientCode, 10, "委託者コード") +
    name(sender.holderKana, 40) +
    transferDate.slice(5).replace("-", "") +
    bankFields(sender) +
    ACCOUNT_TYPES[sender.accountType] +
    digits(sender.accountNumber, 7, "振込元の口座番号") +
    " ".repeat(17);
  let total = 0n;
  const records = transfers.map(({ recipient, amount }) => {
    if (amount <= 0n) throw new RangeError("振込額は 1 円以上で指定してください");
    if (kind !== "general" && recipient.accountType === "savings")
      throw new RangeError("給与・賞与の振込先は普通・当座口座を選んでください");
    total += amount;
    return (
      "2" +
      bankFields(recipient) +
      "0000" +
      ACCOUNT_TYPES[recipient.accountType] +
      digits(recipient.accountNumber, 7, "振込先の口座番号") +
      name(recipient.holderKana, 30) +
      number(amount, 10) +
      "0" +
      (kind === "general" ? "0".repeat(20) + "7" + " ".repeat(8) : " ".repeat(29))
    );
  });
  const trailer = "8" + number(BigInt(transfers.length), 6) + number(total, 12) + " ".repeat(101);
  return Buffer.concat([header, ...records, trailer, "9" + " ".repeat(119)].map(encodeRecord));
}
