"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { saveNoticeAction } from "./actions";

type Operation = Parameters<typeof saveNoticeAction>[2];
type Document = { id: string; name: string };

export function NoticeEditor({
  id,
  partnerId,
  today,
  subject,
  renewal,
  terminationOn,
  documents,
}: {
  id: string;
  partnerId: string;
  today: string;
  subject: boolean | null;
  renewal: string;
  terminationOn: string | null;
  documents: Document[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [policy, setPolicy] = useState(renewal);
  const form = (operation: Operation, label: string, children: React.ReactNode) => (
    <form
      className="grid max-w-xl gap-3 border-t border-border py-4"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        start(async () => {
          const result = await saveNoticeAction(id, partnerId, operation, data);
          if (!result.ok) setError(result.error);
          else {
            setError("");
            router.refresh();
          }
        });
      }}
    >
      <h2 className="font-bold">{label}</h2>
      {children}
      <Button size="sm" type="submit" disabled={pending} className="w-fit">
        {label}
      </Button>
    </form>
  );
  const method = (operation: "disclosure" | "notice" | "exempt") => (
    <FormField
      label={operation === "exempt" ? "事由" : "方法"}
      htmlFor={`${id}-${operation}-method`}
    >
      <Select id={`${id}-${operation}-method`} name="method" required>
        <option value="">選んでください</option>
        {(operation === "exempt"
          ? ["災害等で予告が困難", "契約期間が30日以下の個別契約", "相手の責めに帰すべき事由"]
          : ["書面", "電子メール", "FAX", "その他の電子的方法"]
        ).map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </Select>
    </FormField>
  );
  const evidence = (operation: "disclosure" | "notice" | "exempt", required: boolean) => (
    <FormField label="証憑" htmlFor={`${id}-${operation}-document`}>
      <Select id={`${id}-${operation}-document`} name="documentId" required={required}>
        <option value="">選んでください</option>
        {documents.map((document) => (
          <option key={document.id} value={document.id}>
            {document.name}
          </option>
        ))}
      </Select>
    </FormField>
  );
  const date = (operation: "disclosure" | "notice") => (
    <FormField label="記録した日" htmlFor={`${id}-${operation}-recorded`}>
      <Input
        id={`${id}-${operation}-recorded`}
        name="recordedOn"
        type="date"
        max={today}
        defaultValue={today}
        required
      />
    </FormField>
  );
  return (
    <div className="mt-5">
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {form(
        "subject",
        "対象を確認する",
        <FormField label="フリーランス法の対象" htmlFor={`${id}-subject`}>
          <Select
            id={`${id}-subject`}
            name="subject"
            defaultValue={subject === null ? "" : subject ? "yes" : "no"}
          >
            <option value="">未確認</option>
            <option value="yes">対象</option>
            <option value="no">対象外</option>
          </Select>
        </FormField>,
      )}
      {form(
        "renewal",
        "更新方針を保存する",
        <>
          <FormField label="更新方針" htmlFor={`${id}-renewal`}>
            <Select
              id={`${id}-renewal`}
              name="renewal"
              value={policy}
              onChange={(event) => setPolicy(event.currentTarget.value)}
            >
              <option value="undecided">未定</option>
              <option value="renew">更新する</option>
              <option value="end">更新しない</option>
            </Select>
          </FormField>
          {policy === "end" ? (
            <FormField label="中途解除日（任意）" htmlFor={`${id}-termination`}>
              <Input
                id={`${id}-termination`}
                name="terminationOn"
                type="date"
                defaultValue={terminationOn ?? ""}
              />
            </FormField>
          ) : null}
        </>,
      )}
      {subject &&
        form(
          "disclosure",
          "条件の明示を記録する",
          <>
            {date("disclosure")}
            {method("disclosure")}
            {evidence("disclosure", true)}
          </>,
        )}
      {subject &&
        renewal === "end" &&
        form(
          "notice",
          "予告を記録する",
          <>
            {date("notice")}
            {method("notice")}
            {evidence("notice", true)}
          </>,
        )}
      {subject &&
        renewal === "end" &&
        form(
          "exempt",
          "予告の例外を記録する",
          <>
            <input type="hidden" name="recordedOn" value={today} />
            {method("exempt")}
            <FormField label="理由" htmlFor={`${id}-reason`}>
              <Input id={`${id}-reason`} name="reason" maxLength={500} required />
            </FormField>
            {evidence("exempt", false)}
          </>,
        )}
    </div>
  );
}
