"use client";

import { useState } from "react";
import { createPickerPartnerAction } from "./actions";
import { Input } from "@/components/ui/form";
type Recipient = { id: string; name: string; isActive: boolean; linkedCustomer?: string };
type CreatedPartner = Extract<
  Awaited<ReturnType<typeof createPickerPartnerAction>>,
  { ok: true }
>["data"];

export function PartnerPicker({
  id,
  partners,
  selectedId,
  disabled,
  invalid,
  onSelect,
  onCreated,
  allowCreate = true,
  kind = "customer",
  freeName,
  onNameChange,
}: {
  id: string;
  partners: readonly Recipient[];
  selectedId: string;
  disabled?: boolean;
  invalid?: boolean;
  onSelect: (partnerId: string) => void;
  onCreated: (partner: CreatedPartner) => void;
  allowCreate?: boolean;
  kind?: "customer" | "vendor";
  freeName?: string;
  onNameChange?: (name: string) => void;
}) {
  const selected = partners.find((partner) => partner.id === selectedId);
  const [query, setQuery] = useState(() =>
    selected ? `${selected.name}${selected.isActive ? "" : "（無効）"}` : (freeName ?? ""),
  );
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const normalizedQuery = query.trim().normalize("NFKC").toLocaleLowerCase("ja");
  const matches = partners.filter(
    (partner) =>
      (partner.isActive || partner.id === selectedId || partner.linkedCustomer) &&
      (!normalizedQuery ||
        partner.name.normalize("NFKC").toLocaleLowerCase("ja").includes(normalizedQuery)),
  );
  const hasExactName = partners.some(
    (partner) => partner.name.trim().normalize("NFKC").toLocaleLowerCase("ja") === normalizedQuery,
  );
  const canCreate = allowCreate && normalizedQuery.length > 0 && !hasExactName;
  const optionCount = matches.length + Number(canCreate);
  const listId = `${id}-options`;
  // A free name that matches nothing has no list to show.
  const expanded = open && (allowCreate || optionCount > 0);

  function choose(partner: Recipient) {
    if (!partner.isActive) return;
    setQuery(partner.name);
    onNameChange?.(partner.name);
    setOpen(false);
    setCreateError(null);
    onSelect(partner.id);
  }

  async function create() {
    if (!canCreate || creating) return;
    setCreating(true);
    setCreateError(null);
    const result = await createPickerPartnerAction(query.trim(), kind);
    setCreating(false);
    if (!result.ok) {
      setCreateError(result.error);
      return;
    }
    setQuery(result.data.name);
    setOpen(false);
    onCreated(result.data);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" && open && optionCount > 0) {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % optionCount);
    } else if (event.key === "ArrowUp" && open && optionCount > 0) {
      event.preventDefault();
      setActiveIndex((index) => (index + optionCount - 1) % optionCount);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const active = matches[activeIndex];
      if (open && active?.isActive) choose(active);
      else if (open && canCreate && activeIndex === matches.length) void create();
      else setOpen(true);
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  }

  return (
    <div
      className="relative min-w-0"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Input
        id={id}
        type="search"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={
          open && activeIndex < optionCount ? `${listId}-${activeIndex}` : undefined
        }
        aria-invalid={invalid || undefined}
        autoComplete="off"
        placeholder="取引先名を入力"
        value={query}
        disabled={disabled}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setQuery(next);
          onNameChange?.(next);
          setOpen(true);
          setActiveIndex(0);
          setCreateError(null);
          if (next.trim() !== selected?.name) onSelect("");
        }}
        onKeyDown={onKeyDown}
      />
      {expanded ? (
        <div className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-lg">
          <ul id={listId} role="listbox" aria-label="取引先候補" className="flex flex-col gap-0.5">
            {matches.map((partner, index) => (
              <li
                key={partner.id}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={partner.id === selectedId}
                aria-disabled={!partner.isActive}
                className={`max-md:min-h-11 [overflow-wrap:anywhere] rounded-md px-2.5 py-2 text-[14px] ${partner.isActive ? "cursor-pointer hover:bg-surface-2" : "text-muted"} ${index === activeIndex ? "bg-surface-2" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(partner)}
              >
                {partner.name}
                {!partner.isActive ? (
                  <span className="ml-2 text-[12px]">{partner.linkedCustomer ?? "無効"}</span>
                ) : null}
              </li>
            ))}
            {canCreate ? (
              <li
                id={`${listId}-${matches.length}`}
                role="option"
                aria-selected={false}
                aria-disabled={creating}
                className={`cursor-pointer max-md:min-h-11 [overflow-wrap:anywhere] rounded-md px-2.5 py-2 text-[14px] font-bold hover:bg-surface-2 ${activeIndex === matches.length ? "bg-surface-2" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void create()}
              >
                {creating ? "追加中…" : `「${query.trim()}」を取引先に追加`}
              </li>
            ) : null}
          </ul>
          {allowCreate && normalizedQuery && matches.length === 0 && !canCreate ? (
            <p role="status" className="px-2.5 py-2 text-[12px] text-muted">
              同名の取引先は無効
            </p>
          ) : null}
          {createError ? (
            <p role="alert" className="px-2.5 py-2 text-[12px] font-bold text-danger">
              {createError}
            </p>
          ) : null}
          <span className="sr-only">候補を上下キーで選び Enter で確定できます</span>
        </div>
      ) : null}
    </div>
  );
}
