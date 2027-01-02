import { z } from "zod";
import {
  booleanField,
  enumField,
  enumWithDefault,
  fromText,
  idField,
  ok,
  optionalIdField,
  optionalText,
  problem,
  type Conversion,
} from "./schema-fields";

// 利用者 (23-users-and-expenses §1, §4)

/** The roles of 23 §1, strongest first (the order of the list and of the select). */
export const USER_ROLES = ["owner", "accountant", "viewer", "employee"] as const;

const EMAIL_MAX_LENGTH = 254;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** How an email is compared and stored: without the surrounding spaces, in lower case. */
export function normalizeUserEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** メール: trimmed and lower-cased, then checked for the `name@example.com` shape. */
export const userEmailField = fromText("メール", (text): Conversion<string> => {
  const email = normalizeUserEmail(text);
  if (email === "") return problem("メールを入力してください");
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email)) {
    return problem("メールの形式が正しくありません（例: name@example.com）");
  }
  return ok(email);
});

const userNameField = optionalText("名前", 40);

const userOrganizationFields = {
  employeeId: optionalIdField("従業員台帳"),
  defaultSegmentId: optionalIdField("既定のセグメント"),
  managerId: optionalIdField("承認者（上長）"),
};

/** 追加 (23 §4): the role defaults to 閲覧. */
export const userCreateSchema = z.object({
  email: userEmailField,
  name: userNameField,
  customerAccess: z.boolean().default(false),
  payrollAccess: z.boolean().default(false),
  role: enumWithDefault("役割", USER_ROLES, "viewer"),
  ...userOrganizationFields,
});
export type UserCreateInput = z.input<typeof userCreateSchema>;

/** 名前 / 役割 of a row (saved on blur or on change). Omitted keys are left as they are. */
export const userUpdateSchema = z.object({
  id: idField("利用者"),
  name: userNameField.optional(),
  customerAccess: z.boolean().optional(),
  payrollAccess: z.boolean().optional(),
  role: enumField("役割", USER_ROLES).optional(),
  ...z.object(userOrganizationFields).partial().shape,
});
export type UserUpdateInput = z.input<typeof userUpdateSchema>;

/** 無効にする / 有効にする. */
export const userActiveSchema = z.object({
  id: idField("利用者"),
  isActive: booleanField("状態"),
});
export type UserActiveInput = z.input<typeof userActiveSchema>;
