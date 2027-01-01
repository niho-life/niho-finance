"use client";

import Link from "next/link";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { describedBy, FormField, Input, Select } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/action-types";
import { formatDate } from "@/lib/format";
import { useSettingsForm } from "@/components/settings/settings-form";

export interface CompanyFormValues {
  name: string;
  nameKana: string;
  representative: string;
  address: string;
  foundedOn: string;
  fiscalYearEndMonth: string;
  corporateNumber: string;
  invoiceRegistrationNumber: string;
  invoiceRegisteredOn: string;
}

const MONTHS = Array.from({ length: 12 }, (_, index) => String(index + 1));

const PERIOD_HELP = (
  <>
    <Link href="/settings/fiscal-years" className="underline underline-offset-2">
      会計期間
    </Link>
    で変更できます
  </>
);

/**
 * 会社情報 (setup Step 1 and 設定 › 会社情報). Once a fiscal year exists the founding date and 決算月 are
 * read-only here and change with its period (設定 › 会計期間): the periods were derived from them.
 */
export function CompanyForm({
  chooseBooks,
  books = true,
  accounting = true,
  action,
  initial,
  buildingName,
  locked,
  allowFoundingEdit,
  submitLabel,
  showRegisteredOn,
  savedMessage,
}: {
  chooseBooks?: boolean;
  books?: boolean;
  /** Off where nothing uses the registration numbers: the stored ones are kept. */
  accounting?: boolean;
  action: (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;
  initial: CompanyFormValues;
  buildingName?: string;
  locked: boolean;
  allowFoundingEdit?: boolean;
  submitLabel: string;
  /** 登録日 is a settings field; the setup keeps the stored value. */
  showRegisteredOn: boolean;
  /** Toast after a save that stays on the page. */
  savedMessage?: string;
}) {
  const id = useId();
  const toast = useToast();
  const shown = JSON.stringify({ ...initial, buildingName });
  const { props, pending, error, dirty } = useSettingsForm(
    (formData) => {
      formData.set("shown", shown);
      return action(null, formData);
    },
    {
      formKey: shown,
      onSuccess: () => {
        if (savedMessage) toast(savedMessage);
      },
    },
  );
  const fieldError = (name: string) => error?.fieldErrors[name];
  const field = (name: keyof CompanyFormValues) => `${id}-${name}`;

  return (
    <form key={shown} {...props} noValidate className="flex flex-col gap-5">
      <div className="grid gap-4 md:grid-cols-2">
        <FormField label="商号" htmlFor={field("name")} required error={fieldError("name")}>
          <Input
            id={field("name")}
            name="name"
            defaultValue={initial.name}
            autoComplete="organization"
            required
            {...describedBy(field("name"), { error: fieldError("name") })}
          />
        </FormField>
        <FormField label="カナ" htmlFor={field("nameKana")} error={fieldError("nameKana")}>
          <Input
            id={field("nameKana")}
            name="nameKana"
            defaultValue={initial.nameKana}
            {...describedBy(field("nameKana"), { error: fieldError("nameKana") })}
          />
        </FormField>
        <FormField
          label="代表者"
          htmlFor={field("representative")}
          error={fieldError("representative")}
        >
          <Input
            id={field("representative")}
            name="representative"
            defaultValue={initial.representative}
            {...describedBy(field("representative"), { error: fieldError("representative") })}
          />
        </FormField>
        <FormField label="住所" htmlFor={field("address")} error={fieldError("address")}>
          <Input
            id={field("address")}
            name="address"
            defaultValue={initial.address}
            autoComplete="street-address"
            {...describedBy(field("address"), { error: fieldError("address") })}
          />
        </FormField>

        {buildingName !== undefined && (
          <FormField
            label="建物名・部署名"
            htmlFor={id + "-buildingName"}
            error={fieldError("buildingName")}
            help="見積書・請求書・納品書で住所の次の行に表示します"
          >
            <Input
              id={id + "-buildingName"}
              name="buildingName"
              defaultValue={buildingName}
              maxLength={100}
            />
          </FormField>
        )}
        {locked ? (
          <>
            {allowFoundingEdit ? (
              <FormField
                label="設立日"
                htmlFor={field("foundedOn")}
                error={fieldError("foundedOn")}
              >
                <Input
                  id={field("foundedOn")}
                  type="date"
                  name="foundedOn"
                  defaultValue={initial.foundedOn}
                  required
                />
              </FormField>
            ) : (
              <FormField
                label="設立日"
                htmlFor={field("foundedOn")}
                help={books ? PERIOD_HELP : undefined}
                error={fieldError("foundedOn")}
              >
                <Input
                  id={field("foundedOn")}
                  value={formatDate(initial.foundedOn)}
                  readOnly
                  {...describedBy(field("foundedOn"), {
                    help: true,
                    error: fieldError("foundedOn"),
                  })}
                />
                <input type="hidden" name="foundedOn" value={initial.foundedOn} />
              </FormField>
            )}
            <FormField
              label="決算月"
              htmlFor={field("fiscalYearEndMonth")}
              help={books ? PERIOD_HELP : undefined}
              error={fieldError("fiscalYearEndMonth")}
            >
              <Input
                id={field("fiscalYearEndMonth")}
                value={`${initial.fiscalYearEndMonth} 月`}
                readOnly
                {...describedBy(field("fiscalYearEndMonth"), {
                  help: true,
                  error: fieldError("fiscalYearEndMonth"),
                })}
              />
              <input type="hidden" name="fiscalYearEndMonth" value={initial.fiscalYearEndMonth} />
            </FormField>
          </>
        ) : (
          <>
            <FormField
              label="設立日"
              htmlFor={field("foundedOn")}
              required
              error={fieldError("foundedOn")}
            >
              <Input
                id={field("foundedOn")}
                name="foundedOn"
                type="date"
                defaultValue={initial.foundedOn}
                required
                {...describedBy(field("foundedOn"), {
                  help: true,
                  error: fieldError("foundedOn"),
                })}
              />
            </FormField>
            <FormField
              label="決算月"
              htmlFor={field("fiscalYearEndMonth")}
              required
              help="定款の決算月"
              error={fieldError("fiscalYearEndMonth")}
            >
              <Select
                id={field("fiscalYearEndMonth")}
                name="fiscalYearEndMonth"
                required
                defaultValue={initial.fiscalYearEndMonth}
                {...describedBy(field("fiscalYearEndMonth"), {
                  help: true,
                  error: fieldError("fiscalYearEndMonth"),
                })}
              >
                <option value="">選んでください</option>
                {MONTHS.map((month) => (
                  <option key={month} value={month}>
                    {month} 月
                  </option>
                ))}
              </Select>
            </FormField>
          </>
        )}

        {chooseBooks && (
          <FormField label="帳簿の付け方" htmlFor={id + "-books"}>
            <Select id={id + "-books"} name="books">
              <option value="niho">このアプリで付ける</option>
              <option value="external">別の会計ソフトに仕訳を渡す</option>
            </Select>
          </FormField>
        )}
        {accounting ? (
          <>
            <FormField
              label="法人番号"
              htmlFor={field("corporateNumber")}
              help="13 桁"
              error={fieldError("corporateNumber")}
            >
              <Input
                id={field("corporateNumber")}
                name="corporateNumber"
                defaultValue={initial.corporateNumber}
                inputMode="numeric"
                autoComplete="off"
                {...describedBy(field("corporateNumber"), {
                  help: true,
                  error: fieldError("corporateNumber"),
                })}
              />
            </FormField>
            <FormField
              label="インボイス登録番号"
              htmlFor={field("invoiceRegistrationNumber")}
              help="T と 13 桁"
              error={fieldError("invoiceRegistrationNumber")}
            >
              <Input
                id={field("invoiceRegistrationNumber")}
                name="invoiceRegistrationNumber"
                defaultValue={initial.invoiceRegistrationNumber}
                autoComplete="off"
                {...describedBy(field("invoiceRegistrationNumber"), {
                  help: true,
                  error: fieldError("invoiceRegistrationNumber"),
                })}
              />
            </FormField>
            {showRegisteredOn ? (
              <FormField
                label="登録日"
                htmlFor={field("invoiceRegisteredOn")}
                error={fieldError("invoiceRegisteredOn")}
              >
                <Input
                  id={field("invoiceRegisteredOn")}
                  name="invoiceRegisteredOn"
                  type="date"
                  defaultValue={initial.invoiceRegisteredOn}
                  {...describedBy(field("invoiceRegisteredOn"), {
                    help: true,
                    error: fieldError("invoiceRegisteredOn"),
                  })}
                />
              </FormField>
            ) : (
              <input type="hidden" name="invoiceRegisteredOn" value={initial.invoiceRegisteredOn} />
            )}
          </>
        ) : (
          (["corporateNumber", "invoiceRegistrationNumber", "invoiceRegisteredOn"] as const).map(
            (name) => <input key={name} type="hidden" name={name} value={initial[name]} />,
          )
        )}
      </div>

      {error && Object.keys(error.fieldErrors).length === 0 ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {error.error}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={pending || (!!savedMessage && !dirty)}>
          {pending ? "保存中…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
