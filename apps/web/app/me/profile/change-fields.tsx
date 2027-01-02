"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/action-types";

type Option = { code: string; name: string };
type SearchBank = (query: string, bankCode?: string) => Promise<ActionResult<Option[]>>;

function CodeSearch({
  id,
  label,
  bankCode,
  chosen,
  select,
  searchBank,
}: {
  id: string;
  label: string;
  bankCode?: string;
  chosen: Option | null;
  select: (value: Option | null) => void;
  searchBank: SearchBank;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Option[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function search() {
    if (pending) return;
    setError(null);
    start(async () => {
      const result = await searchBank(query, bankCode);
      if (result.ok) setResults(result.data);
      else setError(result.error);
    });
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <FormField label={label} htmlFor={id}>
          <Input
            id={id}
            value={chosen?.name ?? query}
            maxLength={60}
            autoComplete="off"
            onChange={(event) => {
              select(null);
              setQuery(event.currentTarget.value);
              setResults(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (!pending) search();
            }}
          />
        </FormField>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={search}
          aria-disabled={pending}
          className="min-h-11"
        >
          検索
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {results ? (
        <FormField label={`検索結果から${label}を選ぶ`} htmlFor={`${id}-results`}>
          <Select
            id={`${id}-results`}
            value={chosen?.code ?? ""}
            onChange={(event) => {
              select(results.find((row) => row.code === event.currentTarget.value) ?? null);
              setResults(null);
            }}
          >
            <option value="">{results.length ? "選ぶ" : "見つかりませんでした"}</option>
            {results.map((row) => (
              <option key={row.code} value={row.code}>
                {row.name}
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}
    </div>
  );
}

const FIELDS = {
  name: [["name", "氏名"]],
  address: [
    ["postalCode", "郵便番号"],
    ["municipality", "市区町村"],
    ["street", "番地・建物"],
  ],
} as const;

export function ProfileChangeFields({
  save,
  searchBank,
  employee = false,
  bankOnly = false,
}: {
  save: (form: FormData) => Promise<ActionResult<void>>;
  searchBank: SearchBank;
  employee?: boolean;
  bankOnly?: boolean;
}) {
  const prefix = useId();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<keyof typeof FIELDS | "bank">("bank");
  const [bank, setBank] = useState<Option | null>(null);
  const [branch, setBranch] = useState<Option | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <>
      <Button
        size="sm"
        className="min-h-11"
        onClick={() => {
          setError("");
          setKind("bank");
          setBank(null);
          setBranch(null);
          setOpen(true);
        }}
      >
        {employee ? "変更を届ける" : bankOnly ? "振込先を設定する" : "登録情報を変更する"}
      </Button>
      <Sheet
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        title="登録情報の変更"
      >
        <form
          key={String(open)}
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending) return;
            const data = new FormData(event.currentTarget);
            start(async () => {
              const result = await save(data);
              if (!result.ok) {
                setError(result.error);
                return;
              }
              setOpen(false);
              toast(employee ? "変更を届けました" : "登録情報を更新しました");
            });
          }}
        >
          {bankOnly ? (
            <input type="hidden" name="kind" value="bank" />
          ) : (
            <FormField label="変更する項目" htmlFor={`${prefix}-kind`}>
              <Select
                id={`${prefix}-kind`}
                name="kind"
                value={kind}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === "bank" || value === "name" || value === "address") {
                    setKind(value);
                    setBank(null);
                    setBranch(null);
                  }
                }}
              >
                <option value="bank">振込先</option>
                <option value="address">住所</option>
                <option value="name">氏名</option>
              </Select>
            </FormField>
          )}
          {kind === "bank" ? (
            <>
              <CodeSearch
                id={`${prefix}-bank`}
                label="金融機関"
                chosen={bank}
                searchBank={searchBank}
                select={(value) => {
                  setBank(value);
                  setBranch(null);
                }}
              />
              {bank ? (
                <CodeSearch
                  key={bank.code}
                  id={`${prefix}-branch`}
                  label="支店"
                  bankCode={bank.code}
                  chosen={branch}
                  searchBank={searchBank}
                  select={setBranch}
                />
              ) : null}
              <input type="hidden" name="bankCode" value={bank?.code ?? ""} />
              <input type="hidden" name="branchCode" value={branch?.code ?? ""} />
              <FormField label="口座の種類" htmlFor={`${prefix}-type`}>
                <Select name="bankType" id={`${prefix}-type`} defaultValue="ordinary">
                  <option value="ordinary">普通</option>
                  <option value="current">当座</option>
                </Select>
              </FormField>
              <FormField label="口座番号" htmlFor={`${prefix}-number`}>
                <Input
                  id={`${prefix}-number`}
                  name="bankNumber"
                  inputMode="numeric"
                  maxLength={7}
                  autoComplete="off"
                  required
                />
              </FormField>
              <FormField label="口座名義（カナ）" htmlFor={`${prefix}-holder`}>
                <Input
                  id={`${prefix}-holder`}
                  name="bankHolder"
                  maxLength={30}
                  autoComplete="off"
                  required
                />
              </FormField>
              <p className="text-xs text-muted">口座名義は振込用の半角カナにそろえて保存します。</p>
            </>
          ) : (
            FIELDS[kind].map(([name, label]) => (
              <FormField key={name} label={label} htmlFor={`${prefix}-${name}`}>
                <Input
                  id={`${prefix}-${name}`}
                  name={name}
                  maxLength={name === "street" ? 160 : 100}
                  inputMode={name === "postalCode" ? "numeric" : undefined}
                  required={name !== "postalCode"}
                />
              </FormField>
            ))
          )}
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <Button type="submit" aria-disabled={pending} variant="primary">
            {pending ? "保存中…" : employee ? "経理に届ける" : "変更を保存する"}
          </Button>
        </form>
      </Sheet>
    </>
  );
}
