"use client";

import { useId } from "react";
import { Checkbox, FormField, Select } from "@/components/ui/form";

export type ReadScope = "all" | "office" | "people";
export type EditScope = "readers" | "office" | "people";
export interface AccessSetting {
  read: ReadScope;
  edit: EditScope;
  members: { userId: string; canEdit: boolean }[];
}
export interface AccessOptions {
  own: AccessSetting | null;
  inherited: { folder: string | null; setting: AccessSetting };
  /** Without the owners: they always edit everything. */
  people: readonly { id: string; name: string }[];
  me: string;
}

const READ = { all: "全員", office: "管理者と経理", people: "選んだ人" } as const;

/** The nearest setting wins, so the choice is one of: follow the folder, or replace it. */
export function AccessFields({
  options,
  value,
  onChange,
}: {
  options: AccessOptions;
  value: AccessSetting | null;
  onChange: (value: AccessSetting | null) => void;
}) {
  const id = useId();
  const { folder, setting } = options.inherited;
  const choices = [
    ["", "フォルダに合わせる", `${folder ? `${folder}: ` : ""}${READ[setting.read]}`],
    ["all", READ.all, null],
    ["office", READ.office, null],
    ["people", READ.people, null],
  ] as const;

  // Who sets it stays in, unless they take themselves out.
  const own = options.people.some(({ id: userId }) => userId === options.me)
    ? [{ userId: options.me, canEdit: true }]
    : [];

  function choose(read: ReadScope | "") {
    if (!read) return onChange(null);
    const edit = read === "office" ? "office" : read === "people" ? "people" : "readers";
    const members = value?.members.length ? value.members : own;
    onChange({ read, edit, members: read === "people" ? members : [] });
  }

  function member(userId: string, level: "none" | "read" | "edit") {
    if (!value) return;
    const members = value.members.filter((item) => item.userId !== userId);
    if (level !== "none") members.push({ userId, canEdit: level === "edit" });
    onChange({ ...value, members });
  }

  return (
    <div className="flex flex-col gap-5">
      <fieldset className="flex flex-col">
        <legend className="mb-1 text-[13px] font-bold">閲覧権限</legend>
        {choices.map(([read, label, detail]) => (
          <label
            key={read}
            className="flex min-h-11 cursor-pointer items-center gap-3 border-b border-border py-2 text-[14px] last:border-0"
          >
            <input
              type="radio"
              name={`${id}-read`}
              value={read}
              checked={(value?.read ?? "") === read}
              onChange={() => choose(read)}
              className="size-4 shrink-0 accent-[var(--primary)]"
            />
            <span className="min-w-0 flex-1">{label}</span>
            {detail ? <span className="text-[12px] text-muted">{detail}</span> : null}
          </label>
        ))}
      </fieldset>
      {value?.read === "all" ? (
        <FormField label="編集権限" htmlFor={`${id}-edit`}>
          <Select
            id={`${id}-edit`}
            value={value.edit}
            onChange={(event) => {
              const edit = event.currentTarget.value as EditScope;
              onChange({ ...value, edit, members: edit === "people" ? own : [] });
            }}
          >
            <option value="readers">全員</option>
            <option value="office">管理者と経理</option>
            <option value="people">選んだ人</option>
          </Select>
        </FormField>
      ) : null}
      {value && (value.read === "people" || value.edit === "people") ? (
        <ul aria-label="選んだ人" className="divide-y divide-border border-y border-border">
          <li className="flex min-h-11 items-center justify-between gap-3">
            <Checkbox id={`${id}-owners`} label="管理者" checked disabled readOnly />
            {value.read === "people" ? (
              <span className="w-24 px-3 text-[14px] text-muted">編集</span>
            ) : null}
          </li>
          {options.people.map(({ id: userId, name }) => {
            const chosen = value.members.find((item) => item.userId === userId);
            return (
              <li key={userId} className="flex min-h-11 items-center justify-between gap-3">
                <Checkbox
                  id={`${id}-${userId}`}
                  label={name}
                  className="min-h-11 min-w-0 flex-1"
                  checked={Boolean(chosen)}
                  onChange={(event) =>
                    member(
                      userId,
                      !event.currentTarget.checked
                        ? "none"
                        : value.read === "people"
                          ? "read"
                          : "edit",
                    )
                  }
                />
                {chosen && value.read === "people" ? (
                  <Select
                    aria-label={`${name}の権限`}
                    className="w-24"
                    value={chosen.canEdit ? "edit" : "read"}
                    onChange={(event) =>
                      member(userId, event.currentTarget.value as "read" | "edit")
                    }
                  >
                    <option value="read">閲覧</option>
                    <option value="edit">編集</option>
                  </Select>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
