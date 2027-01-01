"use client";
import { useState, useId } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { saveCustomerAction, contactAction } from "./actions";
import { Revision, CustomerSheet, HandlerField, Options } from "./fields";
import type { Context } from "./data";
import type { getCustomer } from "@niho-finance/db";

export type Customer = NonNullable<Awaited<ReturnType<typeof getCustomer>>>;
type Contact = Customer["contacts"][number];
function ContactFields({ row, extra = false }: { row?: Contact | Customer; extra?: boolean }) {
  const id = useId();
  const fields = extra
    ? ([
        ["nameKana", "ふりがな", "text"],
        ["mobile", "携帯", "tel"],
      ] as const)
    : ([
        ["phone", "電話", "tel"],
        ["email", "メール", "email"],
      ] as const);
  return (
    <>
      {fields.map(([name, label, type]) => (
        <FormField key={name} label={label} htmlFor={id + name}>
          <Input name={name} id={id + name} type={type} defaultValue={row?.[name] ?? ""} />
        </FormField>
      ))}
    </>
  );
}
export function CustomerEditor({ context, customer }: { context: Context; customer?: Customer }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [duplicates, setDuplicates] = useState<{ id: string; name: string }[]>([]);

  const id = useId();
  const title = customer ? "基本の情報を変更" : "顧客を追加";
  return (
    <>
      <Button
        variant={customer ? "secondary" : "primary"}
        size={customer ? "sm" : "md"}
        onClick={() => {
          setDuplicates([]);
          setOpen(true);
        }}
      >
        {customer ? "変更" : title}
      </Button>
      {open && (
        <CustomerSheet
          title={title}
          close={() => setOpen(false)}
          wide
          onChange={() => {
            if (duplicates.length) setDuplicates([]);
          }}
          label={duplicates.length ? "別の顧客として追加" : customer ? "保存" : "追加"}
          onSuccess={(result) => {
            if (!result.id) {
              setDuplicates(result.duplicates);
              return false;
            }
            if (!customer) router.push("/customers/" + result.id);
            return true;
          }}
          save={saveCustomerAction}
        >
          {duplicates.length > 0 && <input type="hidden" name="separate" value="yes" />}
          {customer && <Revision row={customer} />}
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="区分" htmlFor={id + "kind"}>
              <Select id={id + "kind"} name="kind" defaultValue={customer?.kind ?? "company"}>
                <Options labels={context.kinds} />
              </Select>
            </FormField>
            <FormField label="名前" htmlFor={id + "name"} required>
              <Input
                name="name"
                id={id + "name"}
                required
                maxLength={100}
                defaultValue={customer?.name}
              />
            </FormField>
          </div>
          <ContactFields row={customer} />
          <HandlerField context={context} current={customer?.assignee} optional />
          <FormField label="きっかけ" htmlFor={id + "source"}>
            <Input
              name="source"
              id={id + "source"}
              defaultValue={customer?.source ?? ""}
              maxLength={50}
            />
          </FormField>
          {!customer && (
            <>
              <h3 className="font-bold">最初の対応</h3>
              <FormField label="種別" htmlFor={id + "kind1"}>
                <Select name="firstKind" id={id + "kind1"}>
                  <Options labels={context.records} />
                </Select>
              </FormField>
              <FormField label="内容" htmlFor={id + "content"}>
                <Textarea name="firstContent" id={id + "content"} maxLength={5000} />
              </FormField>
            </>
          )}
          <details open={!!customer}>
            <summary className="cursor-pointer py-3 font-bold">ほかの項目</summary>
            <div className="grid gap-3">
              <ContactFields extra row={customer} />
              <FormField label="住所" htmlFor={id + "address"}>
                <Input
                  id={id + "address"}
                  name="address"
                  defaultValue={customer?.address ?? ""}
                  maxLength={300}
                />
              </FormField>
              <FormField label="メモ" htmlFor={id + "memo"}>
                <Textarea
                  id={id + "memo"}
                  name="memo"
                  defaultValue={customer?.memo ?? ""}
                  maxLength={2000}
                />
              </FormField>
            </div>
          </details>
          {duplicates.length > 0 && <h3 className="font-bold">同じ電話・メール</h3>}
          {duplicates.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-3">
              {d.name}
              <Link
                className="inline-flex min-h-11 items-center text-primary-ink underline"
                href={"/customers/" + d.id}
              >
                開く
              </Link>
            </div>
          ))}
        </CustomerSheet>
      )}
    </>
  );
}
export function ContactEditor({ customerId, contact }: { customerId: string; contact?: Contact }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        {contact ? "変更" : "連絡先を追加"}
      </Button>
      {open && (
        <CustomerSheet
          title={contact ? "連絡先を変更" : "連絡先を追加"}
          close={() => setOpen(false)}
          save={contactAction}
        >
          <input type="hidden" name="customerId" value={customerId} />
          {contact && <input type="hidden" name="id" value={contact.id} />}
          <FormField label="名前" htmlFor={id + "name"} required>
            <Input
              id={id + "name"}
              name="name"
              defaultValue={contact?.name}
              required
              maxLength={100}
            />
          </FormField>
          <FormField label="役割" htmlFor={id + "role"}>
            <Input
              id={id + "role"}
              name="role"
              defaultValue={contact?.role ?? ""}
              maxLength={100}
            />
          </FormField>
          <ContactFields row={contact} />
          <ContactFields row={contact} extra />
        </CustomerSheet>
      )}
    </>
  );
}
