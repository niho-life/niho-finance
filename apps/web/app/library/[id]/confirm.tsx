"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox, FormField, Input } from "@/components/ui/form";
import { SelectionBar } from "@/components/ui/selection-bar";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import {
  askConfirmationAction,
  confirmAction,
  endConfirmationAction,
  loadAudienceAction,
  remindConfirmationAction,
} from "../actions";
import { Due } from "../view";

export interface RequestView {
  id: string;
  /** 「2 版」 */
  version: string;
  audience: "readers" | "selected";
  userIds: readonly string[];
  due: string | null;
  overdue: boolean;
  ended: boolean;
  /** The content has changed since it was asked. */
  outdated: boolean;
  remindedToday: boolean;
  confirmed: readonly { name: string; detail: string }[];
  pending: readonly string[];
}

/** 確認を求める (40-library §11), as one version of a file, a document or a sheet shows it. */
export interface ConfirmView {
  /** What the one on the screen was asked. */
  mine: { due: string | null; overdue: boolean; by: string; done: string | null } | null;
  /** What is on the screen; null for what is in no version yet. */
  versionId: string | null;
  /** The revision of content that has not yet become a version. */
  seq: number | null;
  /** 「3 版」, or 「最新の内容」 while it is in no version. */
  latest: string;
  today: string;
  /** Newest first, the open one on top; null for who cannot ask. */
  requests: readonly RequestView[] | null;
}

/** `ask` for the form, or the id of the request to look at. */
export type ConfirmPanel = string | null;

export function openRequest(confirm: ConfirmView | null) {
  return confirm?.requests?.find((request) => !request.ended) ?? null;
}

/** It stays in reach to the end of a long text, where the reader presses it. */
export function ConfirmBar({ itemId, confirm }: { itemId: string; confirm: ConfirmView }) {
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { mine, versionId, seq } = confirm;
  if (!mine || mine.done) return null;

  function press() {
    setError(null);
    startTransition(async () => {
      const result = await confirmAction({ id: itemId, versionId, seq });
      if (result.ok) toast("確認を記録しました");
      else setError(result.error);
      router.refresh();
    });
  }

  return (
    <SelectionBar label="資料の確認">
      <span className="min-w-0 flex-1 py-1">
        <span className="block font-bold">確認を求められています</span>
        <span className="flex flex-wrap gap-x-3 text-[12px] text-muted">
          <span className="break-words">{mine.by}</span>
          <Due due={mine.due} overdue={mine.overdue} />
        </span>
        {error ? (
          <span role="alert" className="block font-bold text-danger">
            {error}
          </span>
        ) : null}
      </span>
      <Button
        variant="primary"
        className="max-md:min-h-11"
        aria-disabled={pending}
        onClick={pending ? undefined : press}
      >
        {pending ? "処理中…" : "確認しました"}
      </Button>
    </SelectionBar>
  );
}

/** Beside the content: how far it is, and the finished ones under it. */
export function ConfirmHistory({
  requests,
  onOpen,
}: {
  requests: readonly RequestView[];
  onOpen: (id: string) => void;
}) {
  return (
    <section aria-labelledby="library-confirmations">
      <h2 id="library-confirmations" className="mb-1 text-[15px] font-bold">
        確認
      </h2>
      <ol className="divide-y divide-border border-y border-border">
        {requests.map((request) => (
          <li key={request.id}>
            <button
              type="button"
              onClick={() => onOpen(request.id)}
              className="flex w-full cursor-pointer flex-wrap items-baseline gap-x-3 px-2 py-2 text-left hover:bg-surface-2 max-md:min-h-11"
            >
              <span className={request.ended ? "num text-muted" : "num font-bold"}>
                {request.confirmed.length} / {request.confirmed.length + request.pending.length} 人
              </span>
              <span className="num text-[12px] text-muted">{request.version}</span>
              <span className="ml-auto text-[12px]">
                {request.ended ? (
                  <span className="text-muted">終了</span>
                ) : (
                  <Due due={request.due} overdue={request.overdue && request.pending.length > 0} />
                )}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function ConfirmSheet({
  item,
  confirm,
  panel,
  onPanel,
}: {
  item: { id: string; name: string; revision: number };
  confirm: ConfirmView;
  panel: ConfirmPanel;
  onPanel: (panel: ConfirmPanel) => void;
}) {
  const request = confirm.requests?.find(({ id }) => id === panel);
  const close = () => onPanel(null);
  if (request)
    return (
      <Progress
        item={item}
        request={request}
        latest={confirm.latest}
        onAgain={() => onPanel("ask")}
        onClose={close}
      />
    );
  return panel === "ask" ? <Ask item={item} confirm={confirm} onClose={close} /> : null;
}

function Ask({
  item,
  confirm,
  onClose,
}: {
  item: { id: string; name: string; revision: number };
  confirm: ConfirmView;
  onClose: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const before = openRequest(confirm);
  const [people, setPeople] = useState<{ id: string; name: string }[] | null>(null);
  const [audience, setAudience] = useState(before?.audience ?? "readers");
  const [chosen, setChosen] = useState<readonly string[]>(before?.userIds ?? []);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let current = true;
    void loadAudienceAction({ id: item.id }).then((result) => {
      if (!current) return;
      if (result.ok) setPeople(result.data);
      else setError(result.error);
    });
    return () => {
      current = false;
    };
  }, [item.id]);

  // Someone chosen before may have lost the access since.
  const selected = (people ?? []).filter((person) => chosen.includes(person.id));
  const count = audience === "readers" ? (people?.length ?? 0) : selected.length;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!count || pending) return;
    setError(null);
    const due = new FormData(event.currentTarget).get("dueOn");
    startTransition(async () => {
      const result = await askConfirmationAction({
        itemId: item.id,
        revision: item.revision,
        audience,
        userIds: audience === "selected" ? selected.map((person) => person.id) : [],
        dueOn: typeof due === "string" && due ? due : null,
      });
      if (!result.ok) return setError(result.error);
      toast(`${result.data.count} 人に確認を求めました`);
      onClose();
      router.refresh();
    });
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="確認を求める"
      description={item.name}
      footer={
        <Button
          type="submit"
          form={`${id}-form`}
          variant="primary"
          className="w-full"
          aria-disabled={pending || !count}
        >
          {pending ? "処理中…" : count ? `${count} 人に確認を求める` : "確認を求める"}
        </Button>
      }
    >
      <form id={`${id}-form`} onSubmit={submit} noValidate className="flex flex-col gap-5">
        {people ? (
          people.length ? (
            <>
              <fieldset className="flex flex-col">
                <legend className="mb-1 text-[13px] font-bold">相手</legend>
                {(
                  [
                    ["readers", "閲覧権限のある全員", people.length],
                    ["selected", "選んだ人", selected.length],
                  ] as const
                ).map(([value, label, size]) => (
                  <label
                    key={value}
                    className="flex min-h-11 cursor-pointer items-center gap-3 border-b border-border py-2 text-[14px] last:border-0"
                  >
                    <input
                      type="radio"
                      name="audience"
                      value={value}
                      checked={audience === value}
                      onChange={() => setAudience(value)}
                      className="size-4 shrink-0 accent-[var(--primary)]"
                    />
                    <span className="min-w-0 flex-1">{label}</span>
                    {size ? <span className="num text-[12px] text-muted">{size} 人</span> : null}
                  </label>
                ))}
              </fieldset>
              {audience === "selected" ? (
                <ul aria-label="選んだ人" className="divide-y divide-border border-y border-border">
                  {people.map((person) => (
                    <li key={person.id}>
                      <Checkbox
                        id={`${id}-${person.id}`}
                        label={person.name}
                        className="min-h-11 w-full"
                        checked={chosen.includes(person.id)}
                        onChange={(event) =>
                          setChosen(
                            event.currentTarget.checked
                              ? [...chosen, person.id]
                              : chosen.filter((userId) => userId !== person.id),
                          )
                        }
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
              <FormField label="期限" htmlFor={`${id}-due`}>
                <Input id={`${id}-due`} name="dueOn" type="date" min={confirm.today} />
              </FormField>
            </>
          ) : (
            <p className="text-sm">閲覧権限のある人がほかにいません</p>
          )
        ) : error ? null : (
          <p role="status" className="text-sm text-muted">
            読み込み中…
          </p>
        )}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

function Progress({
  item,
  request,
  latest,
  onAgain,
  onClose,
}: {
  item: { id: string; name: string };
  request: RequestView;
  latest: string;
  onAgain: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { confirmed, pending: waiting } = request;

  function remind() {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const result = await remindConfirmationAction({ id: item.id });
      if (!result.ok) return setError(result.error);
      toast(`${result.data.count} 人に知らせました`);
      router.refresh();
    });
  }

  function end() {
    setError(null);
    startTransition(async () => {
      const result = await endConfirmationAction({ id: item.id });
      if (!result.ok) return setError(result.error);
      setEnding(false);
      onClose();
      toast("依頼を終えました");
      router.refresh();
    });
  }

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={
          <span className="num">
            確認 {confirmed.length} / {confirmed.length + waiting.length} 人
          </span>
        }
        description={
          <span className="flex flex-wrap gap-x-3">
            <span className="num">{request.version}</span>
            <Due due={request.due} overdue={request.overdue && waiting.length > 0} />
            {request.ended ? <span>終了</span> : null}
          </span>
        }
        footer={
          request.ended || !waiting.length ? null : (
            <Button
              variant="primary"
              className="w-full"
              disabled={request.remindedToday}
              aria-disabled={pending}
              onClick={remind}
            >
              {request.remindedToday ? "今日は知らせました" : "未確認の人に知らせる"}
            </Button>
          )
        }
      >
        <div className="flex flex-col gap-6">
          {error && !ending ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          {request.outdated && !request.ended ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border px-4 py-3 text-sm">
              <span>内容が新しくなっています</span>
              <Button size="sm" className="num max-md:min-h-11" onClick={onAgain}>
                {latest}で求め直す
              </Button>
            </div>
          ) : null}
          <People title="未確認" count={waiting.length}>
            {waiting.map((name, index) => (
              <li key={index} className="break-words py-2">
                {name}
              </li>
            ))}
          </People>
          <People title="確認済み" count={confirmed.length}>
            {confirmed.map(({ name, detail }, index) => (
              <li key={index} className="flex flex-wrap justify-between gap-x-3 py-2">
                <span className="min-w-0 break-words">{name}</span>
                <span className="num text-[12px] text-muted">{detail}</span>
              </li>
            ))}
          </People>
          <div className="flex flex-wrap gap-2">
            <a
              href={`/library/${item.id}/confirmations?request=${request.id}`}
              className={buttonClass({ size: "sm", className: "max-md:min-h-11" })}
            >
              CSV をダウンロード
            </a>
            {request.ended ? null : (
              <Button size="sm" className="max-md:min-h-11" onClick={() => setEnding(true)}>
                依頼を終える
              </Button>
            )}
          </div>
        </div>
      </Sheet>
      <ConfirmDialog
        open={ending}
        title="確認の依頼を終えますか"
        confirmLabel="依頼を終える"
        pending={pending}
        error={ending ? error : null}
        onConfirm={end}
        onCancel={() => {
          setEnding(false);
          setError(null);
        }}
      >
        {waiting.length ? <p>未確認の人が {waiting.length} 人います。</p> : null}
      </ConfirmDialog>
    </>
  );
}

function People({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  if (!count) return null;
  return (
    <section aria-label={title}>
      <h3 className="mb-1 flex justify-between text-[13px] font-bold">
        {title}
        <span className="num font-normal text-muted">{count} 人</span>
      </h3>
      <ul className="divide-y divide-border border-y border-border text-sm">{children}</ul>
    </section>
  );
}
