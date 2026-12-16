"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import {
  requestYearEndAction,
  reviewYearEndAction,
  saveSettlementSettingAction,
} from "./intake-actions";

const TARGETS = [
  ["december_salary", "12 月の給与"],
  ["december_bonus", "12 月の賞与"],
  ["january_salary", "翌年 1 月の給与"],
  ["january_bonus", "翌年 1 月の賞与"],
] as const;
const STEPS = [
  "本人と家族",
  "配偶者",
  "扶養する家族",
  "所得と前の勤務先",
  "生命保険料・地震保険料",
  "住宅ローンとその他の控除",
  "確認と提出",
];

export function YearEndIntakeControls({
  canRequest,
  year,
  dueDefault,
  target,
  approved,
  people,
}: {
  canRequest: boolean;
  year: number;
  dueDefault: string;
  target: string;
  approved: boolean;
  people: { id: string; name: string }[];
}) {
  const id = useId();
  const [open, setOpen] = useState<"request" | "settlement" | null>(null);
  const [pending, start] = useTransition();
  const [due, setDue] = useState(dueDefault);
  const [pay, setPay] = useState(target);
  const [januaryApproved, setJanuaryApproved] = useState(approved);
  const [employeeId, setEmployee] = useState("");
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  function save() {
    start(async () => {
      if (open === "request") {
        const result = await requestYearEndAction({
          year,
          due,
          employeeId: employeeId || undefined,
        });
        setError(result.ok ? null : result.error);
        if (result.ok) {
          setOpen(null);
          toast(`${result.data} 人に入力を依頼しました`);
        }
      } else {
        const result = await saveSettlementSettingAction({ year, target: pay, januaryApproved });
        setError(result.ok ? null : result.error);
        if (result.ok) {
          setOpen(null);
          toast("精算先を保存しました");
        }
      }
    });
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canRequest ? (
        <Button
          variant="primary"
          size="sm"
          onClick={() => {
            setError(null);
            setOpen("request");
          }}
        >
          入力を依頼
        </Button>
      ) : null}
      <Button
        size="sm"
        onClick={() => {
          setError(null);
          setOpen("settlement");
        }}
      >
        精算先を設定
      </Button>
      <Sheet
        open={open !== null}
        onClose={() => {
          if (!pending) setOpen(null);
        }}
        title={open === "request" ? "年末調整の入力を依頼" : "精算先の設定"}
        footer={
          <Button
            variant="primary"
            onClick={save}
            disabled={pending || (open === "request" && !due)}
          >
            {open === "request" ? "入力を依頼" : "精算先を保存"}
          </Button>
        }
      >
        <div className="space-y-3">
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          {open === "request" ? (
            <>
              <FormField label="対象" htmlFor={`${id}-employee`}>
                <Select
                  id={`${id}-employee`}
                  value={employeeId}
                  onChange={(event) => setEmployee(event.currentTarget.value)}
                >
                  <option value="">依頼できる全員</option>
                  {people.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="提出期限" htmlFor={`${id}-due`}>
                <Input
                  id={`${id}-due`}
                  type="date"
                  value={due}
                  onChange={(event) => setDue(event.currentTarget.value)}
                />
              </FormField>
            </>
          ) : (
            <>
              <FormField label="反映する支給" htmlFor={`${id}-pay`}>
                <Select
                  id={`${id}-pay`}
                  value={pay}
                  onChange={(event) => setPay(event.currentTarget.value)}
                >
                  {TARGETS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
              </FormField>
              {pay.startsWith("january") ? (
                <Checkbox
                  id={`${id}-approval`}
                  checked={januaryApproved}
                  label="不足額を翌年に徴収できる条件と必要な承認を確認済み"
                  onChange={(event) => setJanuaryApproved(event.currentTarget.checked)}
                />
              ) : null}
            </>
          )}
        </div>
      </Sheet>
    </div>
  );
}

export function YearEndReviewControls({
  id,
  revision,
  returnRequest = false,
}: {
  id: string;
  revision: number;
  returnRequest?: boolean;
}) {
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  function finish(outcome: "accept" | "return") {
    start(async () => {
      const result = await reviewYearEndAction({
        id,
        revision,
        outcome,
        reason: outcome === "return" ? reason : undefined,
        step,
      });
      setError(result.ok ? null : result.error);
      if (result.ok) {
        setOpen(false);
        toast(outcome === "accept" ? "申告を確認しました" : "本人に差し戻しました");
      }
    });
  }
  return (
    <>
      {!open && error ? (
        <p role="alert" className="mb-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="mb-4 flex flex-wrap gap-2">
        {!returnRequest ? (
          <Button variant="primary" disabled={pending} onClick={() => finish("accept")}>
            確認済みにする
          </Button>
        ) : null}
        <Button
          variant={returnRequest ? "primary" : undefined}
          disabled={pending}
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          {returnRequest ? "本人へ差し戻す" : "差し戻す"}
        </Button>
      </div>
      <Sheet
        title={returnRequest ? "本人へ年末調整を差し戻す" : "申告を差し戻す"}
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        footer={
          <Button
            variant="primary"
            disabled={pending || !reason.trim()}
            onClick={() => finish("return")}
          >
            {returnRequest ? "本人へ差し戻す" : "差し戻す"}
          </Button>
        }
      >
        <div className="space-y-3">
          <FormField label="本人が直す段" htmlFor={`${fieldId}-step`}>
            <Select
              id={`${fieldId}-step`}
              value={step}
              onChange={(event) => setStep(Number(event.currentTarget.value))}
            >
              {STEPS.map((label, index) => (
                <option value={index} key={label}>
                  {label}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="差し戻す理由" htmlFor={`${fieldId}-reason`} required>
            <Input
              id={`${fieldId}-reason`}
              value={reason}
              maxLength={400}
              onChange={(event) => setReason(event.currentTarget.value)}
            />
          </FormField>
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
        </div>
      </Sheet>
    </>
  );
}
