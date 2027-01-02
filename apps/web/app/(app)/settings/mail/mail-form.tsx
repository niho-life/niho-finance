"use client";

import { useState, useTransition } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Checkbox, Input, Select, FormField } from "@/components/ui/form";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { formatDateTime } from "@/lib/format";
import { changeMailAction, testMailAction } from "./actions";
import type { mailSettings, SenderGroup } from "./settings";

const messages = {
  activate: "送信メールを切り替えました",
  cancel: "確認待ちの設定を取りやめました",
  delete: "送信メールの設定を削除しました",
};

function Sender({
  group,
  heading,
  timestamp,
  logOnly,
  remove,
}: {
  group: SenderGroup;
  heading?: string;
  timestamp: boolean;
  logOnly: boolean;
  remove: () => void;
}) {
  const { purpose, candidate, saved } = group;
  const [kind, setKind] = useState(saved?.kind ?? "google");
  const [host, setHost] = useState(saved?.host ?? "");
  const [username, setUsername] = useState(saved?.username ?? "");
  const [pending, start] = useTransition();
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();
  const google = kind === "google";
  const reusable =
    saved?.canReuse &&
    saved.username === username.trim() &&
    saved.host === (google ? "smtp.gmail.com" : host.toLowerCase());
  const id = (key: string) => purpose + "-" + key;
  function change(operation: "activate" | "cancel") {
    if (!candidate) return;
    start(async () => {
      const result = await changeMailAction(operation, purpose, candidate.id);
      setError(result.ok ? "" : result.error);
      if (result.ok) toast(messages[operation]);
    });
  }
  return (
    <section className="grid min-w-0 gap-4 [overflow-wrap:anywhere]">
      {heading && <h2 className="font-bold">{heading}</h2>}
      {group.alert && (
        <p role="alert" className="font-bold text-danger">
          {group.alert}
        </p>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">状態</dt>
        <dd>{group.state}</dd>
        {group.from && (
          <>
            <dt className="text-muted">差出人</dt>
            <dd>{group.from}</dd>
          </>
        )}
        {group.server && (
          <>
            <dt className="text-muted">サーバー</dt>
            <dd>{group.server}</dd>
          </>
        )}
      </dl>
      {candidate && !logOnly && (
        <div className="grid gap-2 rounded-card border border-border p-3 text-sm">
          {candidate.sent ? (
            <p>{candidate.to} へ試しのメールを送りました</p>
          ) : (
            <p role="alert" className="text-danger">
              {candidate.error}
            </p>
          )}
          {candidate.at && <time>{formatDateTime(candidate.at)}</time>}
          <p>{candidate.from}</p>
          <div className="flex flex-wrap gap-2">
            {candidate.sent && (
              <Button disabled={pending} variant="primary" onClick={() => change("activate")}>
                届いたので切り替える
              </Button>
            )}
            <Button disabled={pending} onClick={() => change("cancel")}>
              取りやめる
            </Button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {logOnly ? (
        <p>このサーバーは、メールを送らずに記録だけを残す設定です</p>
      ) : (
        <form
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const input = event.currentTarget.elements.namedItem("password");
            if (input instanceof HTMLInputElement) input.value = "";
            setTesting(true);
            start(async () => {
              const result = await testMailAction(data);
              setError(result.ok ? "" : result.error);
              setTesting(false);
            });
          }}
        >
          <fieldset className="grid min-w-0 gap-3" disabled={pending}>
            <input type="hidden" name="purpose" value={purpose} />
            <FormField label="使うメール" htmlFor={id("kind")}>
              <Select
                name="kind"
                id={id("kind")}
                value={kind}
                onChange={(event) => setKind(event.target.value)}
              >
                <option value="google">Google Workspace・Gmail</option>
                <option value="smtp">そのほか（SMTP）</option>
              </Select>
            </FormField>
            {google ? (
              <ol className="list-decimal space-y-1 pl-5 text-sm">
                <li>Google アカウントで 2 段階認証を有効にする</li>
                <li>
                  <a
                    className="text-primary underline"
                    href="https://myaccount.google.com/apppasswords"
                    target="_blank"
                    rel="noreferrer"
                  >
                    アプリ パスワードを作る
                  </a>
                </li>
                <li>表示された 16 文字を、下の欄に貼り付ける</li>
              </ol>
            ) : (
              <>
                <FormField label="サーバー" htmlFor={id("host")}>
                  <Input
                    name="host"
                    id={id("host")}
                    placeholder="smtp.example.com"
                    required
                    maxLength={253}
                    value={host}
                    onChange={(event) => setHost(event.target.value)}
                  />
                </FormField>
                <FormField label="ポート" htmlFor={id("port")}>
                  <Select name="port" id={id("port")} defaultValue={saved?.port ?? 465}>
                    <option value="465">465（TLS）</option>
                    <option value="587">587（STARTTLS）</option>
                  </Select>
                </FormField>
              </>
            )}
            <FormField
              label={google ? "Google のメールアドレス" : "利用者名"}
              htmlFor={id("username")}
            >
              <Input
                id={id("username")}
                name="username"
                type={google ? "email" : "text"}
                required
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
            </FormField>
            <FormField label={google ? "アプリ パスワード" : "パスワード"} htmlFor={id("password")}>
              <Input
                id={id("password")}
                type="password"
                name="password"
                autoComplete="new-password"
                required={!reusable}
                placeholder={reusable ? "保存済み" : undefined}
              />
            </FormField>
            <FormField label="差出人の名前" htmlFor={id("fromName")}>
              <Input
                name="fromName"
                id={id("fromName")}
                maxLength={60}
                defaultValue={saved?.fromName}
              />
            </FormField>
            <FormField label="差出人のアドレス" htmlFor={id("fromAddress")}>
              <Input
                name="fromAddress"
                id={id("fromAddress")}
                type="email"
                maxLength={254}
                required={!google}
                placeholder={google ? username : undefined}
                defaultValue={saved?.fromAddress}
              />
            </FormField>
            {timestamp && (
              <p className="text-sm text-muted">
                タイムスタンプのサービスに、この差出人のアドレスを登録してください
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary">
                {testing ? "送っています" : "試しに送る"}
              </Button>
              {group.activeId && <Button onClick={remove}>設定を削除</Button>}
            </div>
          </fieldset>
        </form>
      )}
    </section>
  );
}

export function MailForm({ settings }: { settings: Awaited<ReturnType<typeof mailSettings>> }) {
  const { customer, internal, timestamp, logOnly, held } = settings;
  const separate = Boolean(internal.activeId || internal.candidate);
  const [split, setSplit] = useState(separate);
  const [removing, setRemoving] = useState<SenderGroup | null>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const toast = useToast();
  function remove(group: SenderGroup) {
    setError("");
    setRemoving(group);
  }
  return (
    <div className="grid min-w-0 max-w-md gap-6">
      <Sender
        key={customer.candidate?.id ?? customer.activeId ?? "customer"}
        group={customer}
        heading={split ? "取引先へ送るメール" : undefined}
        logOnly={logOnly}
        timestamp={timestamp && !split}
        remove={() => remove(customer)}
      />
      {held.map((item) => (
        <div className="grid gap-2" key={item.href}>
          <p>
            {item.title} {item.detail}
          </p>
          <ButtonLink href={item.href}>送付内容を確認</ButtonLink>
        </div>
      ))}
      {!logOnly && (
        <>
          <Checkbox
            label="社内への知らせは、別のメールから送る"
            checked={split}
            onChange={(event) => {
              if (!event.target.checked && separate) remove(internal);
              else setSplit(event.target.checked);
            }}
          />
          {split && (
            <Sender
              key={internal.candidate?.id ?? internal.activeId ?? "internal"}
              group={internal}
              heading="社内への知らせ"
              timestamp={timestamp}
              logOnly={false}
              remove={() => remove(internal)}
            />
          )}
        </>
      )}
      <ConfirmDialog
        open={Boolean(removing)}
        title="送信メールの設定を削除しますか"
        confirmLabel="削除する"
        variant="danger"
        pending={pending}
        error={error}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing) return;
          start(async () => {
            const result = await changeMailAction(
              "delete",
              removing.purpose,
              removing.activeId ?? removing.candidate!.id,
            );
            if (!result.ok) return setError(result.error);
            if (removing.purpose === "internal") setSplit(false);
            toast(messages.delete);
            setRemoving(null);
          });
        }}
      >
        {removing?.removal}
      </ConfirmDialog>
    </div>
  );
}
