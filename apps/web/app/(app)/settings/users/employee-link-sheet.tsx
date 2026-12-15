"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { setUserEmployeeLinkAction } from "./actions";

export interface EmployeeLinkChoice {
  id: string;
  name: string;
  kind: "officer" | "employee";
  isActive: boolean;
  user: { id: string } | null;
}

export function EmployeeLinkSheet({
  userId,
  userName,
  employee,
  choices,
  close,
}: {
  userId: string;
  userName: string;
  employee: EmployeeLinkChoice | undefined;
  choices: EmployeeLinkChoice[];
  close: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const router = useRouter();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();

  function save(employeeId: string | null, confirmed = false) {
    setError(null);
    startTransition(async () => {
      const result = await setUserEmployeeLinkAction({
        id: userId,
        employeeId,
        expectedEmployeeId: employee?.id ?? null,
        confirmed,
      });
      if (!result.ok) {
        setError(result.error);
      } else if (result.data === "needs_confirmation") {
        setConfirming(true);
      } else {
        toast(employeeId ? "従業員台帳に紐づけました" : "紐づけを外しました");
        router.refresh();
        close();
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (employee || selected) save(employee ? null : selected);
  }

  return (
    <>
      <Sheet
        open
        title="従業員台帳の紐づけ"
        description={userName}
        onClose={close}
        footer={
          <Button
            type="submit"
            form={id}
            variant="primary"
            disabled={pending || (!employee && !selected)}
          >
            {employee ? "紐づけを外す" : "紐づける"}
          </Button>
        }
      >
        <form id={id} onSubmit={submit} className="space-y-3">
          {employee ? (
            <p className="text-sm">
              {employee.name}（{employee.kind === "officer" ? "役員" : "従業員"}）
              {employee.isActive ? "" : " · 無効"}
            </p>
          ) : choices.length ? (
            <FormField label="役員・従業員" htmlFor={`${id}-employee`} required>
              <Select
                id={`${id}-employee`}
                value={selected}
                onChange={(event) => setSelected(event.currentTarget.value)}
                required
              >
                <option value="">選ぶ</option>
                {choices.map(({ id: employeeId, name, kind }) => (
                  <option key={employeeId} value={employeeId}>
                    {name}（{kind === "officer" ? "役員" : "従業員"}）
                  </option>
                ))}
              </Select>
            </FormField>
          ) : (
            <p className="text-sm text-muted">紐づけできる役員・従業員はいません</p>
          )}
          {error && !confirming ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
        </form>
      </Sheet>
      <ConfirmDialog
        open={confirming}
        title="従業員台帳の紐づけを外しますか"
        confirmLabel="紐づけを外す"
        variant="danger"
        pending={pending}
        error={error}
        onCancel={() => {
          setConfirming(false);
          setError(null);
        }}
        onConfirm={() => save(null, true)}
      >
        <p>
          {userName} は、紐づけを外すと {employee?.name}{" "}
          の給与明細や年末調整を本人の画面で開けなくなります。給与・賞与の記録は台帳に残ります。
        </p>
      </ConfirmDialog>
    </>
  );
}
