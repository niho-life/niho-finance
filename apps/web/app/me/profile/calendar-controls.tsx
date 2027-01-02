"use client";

import { CALENDAR_SOURCE_LABELS, type CalendarSource } from "@niho-finance/db/calendar-rules";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox } from "@/components/ui/form";
import { InfoButton } from "@/components/ui/info-button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import {
  issueCalendarFeedAction,
  revokeCalendarFeedAction,
  updateCalendarFeedAction,
} from "./calendar-actions";

interface Feed {
  sources: readonly CalendarSource[];
  withNames: boolean;
  lastReadAt: string | null;
}

type Panel = "issue" | "edit" | "reissue" | "revoke" | null;

/** The subscription of the signed-in user (39-calendar §4). */
export function CalendarControls({
  available,
  feed,
}: {
  available: readonly CalendarSource[];
  feed: Feed | null;
}) {
  const id = useId();
  const toast = useToast();
  const [panel, setPanel] = useState<Panel>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const has = (...sources: CalendarSource[]) =>
    sources.some((source) => available.includes(source));
  const names = [
    has("tasks") && "顧客",
    has("contracts", "deadlines") && "契約",
    has("deadlines") && "届出",
  ]
    .filter(Boolean)
    .join("・");
  const shown = feed ? feed.sources.filter((source) => available.includes(source)) : [];

  function open(next: Panel) {
    setError(null);
    setPanel(next);
  }

  function close() {
    setPanel(null);
    setUrl(null);
    setError(null);
  }

  function issue(form: FormData) {
    startTransition(async () => {
      const result = await issueCalendarFeedAction(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      setUrl(result.data.url);
      setPanel("issue");
    });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    if (panel === "issue") {
      issue(form);
      return;
    }
    startTransition(async () => {
      const result = await updateCalendarFeedAction(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      close();
      toast("カレンダーの設定を保存しました");
    });
  }

  function reissue() {
    const form = new FormData();
    for (const source of shown) form.append("sources", source);
    if (feed?.withNames) form.set("withNames", "on");
    issue(form);
  }

  function revoke() {
    startTransition(async () => {
      const result = await revokeCalendarFeedAction();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      close();
      toast("カレンダーの購読を止めました");
    });
  }

  return (
    <section aria-labelledby={`${id}-title`} className="mt-10 max-w-xl">
      <div className="mb-2 flex items-center gap-1">
        <h2 id={`${id}-title`} className="text-[15px] font-bold">
          カレンダー
        </h2>
        <InfoButton label="反映までの時間">
          読み込みの間隔はカレンダーの側で決まります。Google カレンダーでは、変更が出るまで 1
          日ほどかかることがあります。
        </InfoButton>
      </div>
      {feed ? (
        <>
          <dl className="divide-y divide-border border-y border-border text-sm">
            <div className="grid grid-cols-[6em_minmax(0,1fr)] py-3">
              <dt className="text-muted">載せる物</dt>
              <dd className="break-words">
                {shown.map((source) => CALENDAR_SOURCE_LABELS[source]).join("・") || "なし"}
              </dd>
            </div>
            {names ? (
              <div className="grid grid-cols-[6em_minmax(0,1fr)] py-3">
                <dt className="text-muted">題の名前</dt>
                <dd>{feed.withNames ? "入れる" : "入れない"}</dd>
              </div>
            ) : null}
            <div className="grid grid-cols-[6em_minmax(0,1fr)] py-3">
              <dt className="text-muted">最後の読込</dt>
              <dd className="num">{feed.lastReadAt ?? "—"}</dd>
            </div>
          </dl>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" className="max-md:min-h-11" onClick={() => open("edit")}>
              変更
            </Button>
            <Button size="sm" className="max-md:min-h-11" onClick={() => open("reissue")}>
              URL を作り直す
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="max-md:min-h-11"
              onClick={() => open("revoke")}
            >
              購読を止める
            </Button>
          </div>
        </>
      ) : (
        <Button size="sm" className="max-md:min-h-11" onClick={() => open("issue")}>
          予定をカレンダーに出す
        </Button>
      )}

      <Sheet
        open={panel === "issue" || panel === "edit"}
        onClose={close}
        title={url ? "カレンダーに追加" : "カレンダーに載せる物"}
        footer={
          url ? null : (
            <Button
              type="submit"
              form={`${id}-form`}
              variant="primary"
              className="w-full"
              aria-disabled={pending}
            >
              {panel === "issue" ? "URL を発行する" : "保存する"}
            </Button>
          )
        }
      >
        {url ? (
          <IssuedFeed url={url} />
        ) : (
          <form id={`${id}-form`} onSubmit={save} className="flex flex-col gap-5">
            <fieldset className="flex flex-col gap-1">
              <legend className="sr-only">載せる物</legend>
              {available.map((source) => (
                <Checkbox
                  key={source}
                  id={`${id}-${source}`}
                  name="sources"
                  value={source}
                  defaultChecked={feed ? shown.includes(source) : true}
                  className="min-h-11"
                  label={CALENDAR_SOURCE_LABELS[source]}
                />
              ))}
            </fieldset>
            {names ? (
              <div className="border-t border-border pt-3">
                <Checkbox
                  id={`${id}-names`}
                  name="withNames"
                  defaultChecked={feed?.withNames ?? false}
                  className="min-h-11"
                  label={`題に${names}の名前を入れる`}
                />
              </div>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            ) : null}
          </form>
        )}
      </Sheet>

      <ConfirmDialog
        open={panel === "reissue"}
        title="URL を作り直しますか"
        confirmLabel="作り直す"
        pending={pending}
        error={error}
        onConfirm={reissue}
        onCancel={close}
      >
        <p>いまの URL は使えなくなります。カレンダーには、新しい URL を追加し直してください。</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={panel === "revoke"}
        title="カレンダーの購読を止めますか"
        confirmLabel="止める"
        variant="danger"
        pending={pending}
        error={error}
        onConfirm={revoke}
        onCancel={close}
      >
        <p>いまの URL は使えなくなります。カレンダーの側に残った予定は、そちらで消せます。</p>
      </ConfirmDialog>
    </section>
  );
}

/** Shown once: the address is stored only as a hash. */
function IssuedFeed({ url }: { url: string }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const subscribe = url.replace(/^https?:/, "webcal:");
  const links = [
    [
      "Google カレンダー",
      `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(subscribe)}`,
    ],
    ["iPhone・Mac", subscribe],
    ["Outlook", `https://outlook.office.com/calendar/0/addfromweb?url=${encodeURIComponent(url)}`],
  ] as const;

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      toast("URL を選択してコピーしてください");
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        {links.map(([label, href]) => (
          <a
            key={label}
            href={href}
            target={href.startsWith("https:") ? "_blank" : undefined}
            rel="noreferrer"
            className={buttonClass({ className: "min-h-11 w-full" })}
          >
            {label}に追加
          </a>
        ))}
      </div>
      <div>
        <p className="text-[13px] font-bold">ほかのカレンダーで使う URL</p>
        <p className="mt-2 select-all break-all rounded-lg bg-surface-2 px-3 py-2 font-mono text-[13px]">
          {url}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button size="sm" className="max-md:min-h-11" onClick={() => void copy()}>
            {copied ? "コピーしました" : "コピーする"}
          </Button>
          <p className="text-[12px] text-muted">
            URL は閉じると表示できません。共有しないでください
          </p>
        </div>
      </div>
    </div>
  );
}
