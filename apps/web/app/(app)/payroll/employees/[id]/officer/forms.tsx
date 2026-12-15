"use client";

import { formatYen, parseYenInput } from "@niho-finance/ledger";
import {
  OFFICER_REVISION_LABELS,
  OFFICER_REVISION_REASONS,
  type OfficerRevisionReason,
} from "@niho-finance/payroll";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import {
  previewOfficerRevisionAction,
  saveOfficerRevisionAction,
  saveOfficerTermsAction,
} from "./actions";

type Terms = {
  resolutionOn: string | null;
  reappointedOn: string | null;
  extraordinaryOn: string | null;
  bonusPlanned: boolean;
};

function RevisionSheet({
  employeeId,
  basePay,
  hiredOn,
  onClose,
}: {
  employeeId: string;
  basePay: string;
  hiredOn: string | null;
  onClose: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [decisionOn, setDecisionOn] = useState("");
  const [firstPayMonth, setMonth] = useState("");
  const [amount, setAmount] = useState(basePay);
  const [reason, setReason] = useState<OfficerRevisionReason>("regular");
  const [warning, setWarning] = useState<{ amount: bigint; deadline: string } | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const isReduction = (parseYenInput(amount) ?? 0n) < (parseYenInput(basePay) ?? 0n);
  const isAppointment = firstPayMonth === hiredOn?.slice(0, 7);

  useEffect(() => {
    let active = true;
    if (!decisionOn || !firstPayMonth || parseYenInput(amount) === null) return;
    const timer = setTimeout(() => {
      void previewOfficerRevisionAction({ employeeId, decisionOn, firstPayMonth, amount, reason })
        .then((result) => {
          if (!active) return;
          setWarning(
            result.ok && result.data.warning === "late"
              ? { amount: result.data.difference, deadline: result.data.deadline }
              : null,
          );
        })
        .catch(() => {
          if (active) setWarning(null);
        });
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [employeeId, decisionOn, firstPayMonth, amount, reason]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    start(async () => {
      const result = await saveOfficerRevisionAction({
        employeeId,
        decisionOn,
        firstPayMonth,
        amount,
        reason,
      });
      if (!result.ok) return setError(result.error);
      toast("報酬の改定を保存しました");
      router.refresh();
      onClose();
    });
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="報酬を改定"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            閉じる
          </Button>
          <Button form={id} type="submit" variant="primary" disabled={pending}>
            保存
          </Button>
        </>
      }
    >
      <form id={id} className="flex min-w-0 flex-col gap-4" onSubmit={submit}>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <FormField label="決議日" htmlFor={`${id}-decision`} required>
          <Input
            id={`${id}-decision`}
            type="date"
            value={decisionOn}
            onChange={(event) => setDecisionOn(event.currentTarget.value)}
            required
          />
        </FormField>
        <FormField label="最初に払う月" htmlFor={`${id}-month`} required>
          <Input
            id={`${id}-month`}
            type="month"
            value={firstPayMonth}
            onChange={(event) => {
              setMonth(event.currentTarget.value);
              if (reason === "appointment" && event.currentTarget.value !== hiredOn?.slice(0, 7))
                setReason("regular");
            }}
            required
          />
        </FormField>
        <FormField label="新しい月額（円）" htmlFor={`${id}-amount`} required>
          <MoneyInput
            id={`${id}-amount`}
            value={amount}
            onValueChange={(value) => {
              setAmount(value);
              if (
                reason === "deterioration" &&
                (parseYenInput(value) ?? 0n) >= (parseYenInput(basePay) ?? 0n)
              )
                setReason("regular");
            }}
            required
          />
        </FormField>
        <FormField label="改定の理由" htmlFor={`${id}-reason`}>
          <Select
            id={`${id}-reason`}
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value as OfficerRevisionReason)}
          >
            {OFFICER_REVISION_REASONS.map((key) => (
              <option
                key={key}
                value={key}
                disabled={
                  (key === "deterioration" && !isReduction) ||
                  (key === "appointment" && !isAppointment)
                }
              >
                {OFFICER_REVISION_LABELS[key]}
              </option>
            ))}
          </Select>
        </FormField>
        {warning ? (
          <div className="rounded-lg bg-warn-soft p-3 text-sm" role="status">
            <p className="font-bold">
              月額の差 {formatYen(warning.amount)} 円が損金にならない見込みです
            </p>
            <p>
              期首から 3
              か月を過ぎた決議です。役職や職務が大きく変わった場合は理由を選んでください。
            </p>
            <details className="mt-2">
              <summary className="cursor-pointer">判定の根拠</summary>
              <p>法人税法施行令第 69 条。期首から 3 か月を経過する日 {warning.deadline}</p>
            </details>
          </div>
        ) : null}
      </form>
    </Sheet>
  );
}

export function OfficerForms({
  employeeId,
  basePay,
  hiredOn,
  terms,
}: {
  employeeId: string;
  basePay: string;
  hiredOn: string | null;
  terms: Terms;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [bonus, setBonus] = useState(terms.bonusPlanned);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  function saveTerms(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    start(async () => {
      const result = await saveOfficerTermsAction({
        employeeId,
        resolutionOn: values.get("resolutionOn"),
        reappointedOn: values.get("reappointedOn"),
        extraordinaryOn: values.get("extraordinaryOn"),
        bonusPlanned: bonus,
      });
      if (!result.ok) return setError(result.error);
      setError("");
      toast("就任・賞与の情報を保存しました");
      router.refresh();
    });
  }

  return (
    <div className="flex min-w-0 flex-col items-start gap-4">
      <Button variant="primary" onClick={() => setOpen(true)}>
        報酬を改定
      </Button>
      {open ? (
        <RevisionSheet
          employeeId={employeeId}
          basePay={basePay}
          hiredOn={hiredOn}
          onClose={() => setOpen(false)}
        />
      ) : null}
      <details className="w-full border-y border-border py-3">
        <summary className="cursor-pointer font-bold">就任・賞与の情報を編集</summary>
        <form onSubmit={saveTerms} className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
          {error ? (
            <p role="alert" className="text-sm text-danger sm:col-span-2">
              {error}
            </p>
          ) : null}
          <FormField label="株主総会等の決議日" htmlFor={`${id}-resolution`}>
            <Input
              name="resolutionOn"
              id={`${id}-resolution`}
              type="date"
              defaultValue={terms.resolutionOn ?? ""}
            />
          </FormField>
          <FormField label="重任日" htmlFor={`${id}-renewal`}>
            <Input
              name="reappointedOn"
              id={`${id}-renewal`}
              type="date"
              defaultValue={terms.reappointedOn ?? ""}
            />
          </FormField>
          <Checkbox
            id={`${id}-bonus`}
            label="賞与を出す予定"
            checked={bonus}
            onChange={(event) => setBonus(event.currentTarget.checked)}
          />
          <input type="hidden" name="extraordinaryOn" value="" disabled={bonus} />
          {bonus ? (
            <FormField
              label="確認済みの臨時改定事由の発生日"
              htmlFor={`${id}-extraordinary`}
              help="税理士に確認したときに入力"
            >
              <Input
                name="extraordinaryOn"
                id={`${id}-extraordinary`}
                type="date"
                defaultValue={terms.extraordinaryOn ?? ""}
              />
            </FormField>
          ) : null}
          <Button type="submit" disabled={pending} className="justify-self-start">
            保存
          </Button>
        </form>
      </details>
    </div>
  );
}
