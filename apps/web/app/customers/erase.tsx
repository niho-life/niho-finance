"use client";
import { createContext, useContext, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/form";
import { useRowStatus } from "@/components/settings/inline";
import { useToast } from "@/components/ui/toast";
import type { previewCustomerErase } from "@niho-finance/db";
import { previewEraseAction, eraseAction } from "./actions";

type Preview = Awaited<ReturnType<typeof previewCustomerErase>>;
export function noticeUrl(email: string, company: string) {
  const subject = "個人情報の消去について";
  const body =
    "ご依頼いただいた個人情報の消去が完了しました。\r\nご連絡いただき、ありがとうございました。\r\n" +
    company.replace(/[\r\n]+/gu, " ");
  return (
    "mailto:" +
    encodeURIComponent(email) +
    "?subject=" +
    encodeURIComponent(subject) +
    "&body=" +
    encodeURIComponent(body)
  );
}
const Notice = createContext<(preview: Preview) => void>(() => {});
export function EraseNotice({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Preview | null>(null);
  const path = usePathname();
  const [previous, setPrevious] = useState(path);
  if (path !== previous) {
    setPrevious(path);
    if (path !== "/customers/" + notice?.id) setNotice(null);
  }
  return (
    <Notice.Provider value={setNotice}>
      {notice && path === "/customers/" + notice.id && (
        <div className="mb-4" role="status">
          <p>個人情報を消去しました</p>
          {notice.email && (
            <a
              className="inline-flex min-h-11 items-center text-primary-ink underline"
              href={noticeUrl(notice.email, notice.company)}
            >
              本人に知らせるメールを書く
            </a>
          )}
        </div>
      )}
      {children}
    </Notice.Provider>
  );
}
export function EraseButton({ id, className }: { id: string; className?: string }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [asking, setAsking] = useState(false);
  const { pending, track } = useRowStatus();
  const toast = useToast();
  const show = useContext(Notice);
  const router = useRouter();
  async function open() {
    const result = await track(() => previewEraseAction(id));
    if (result.ok) {
      setPreview(result.data);
      setAsking(true);
    } else toast(result.error, { tone: "error" });
  }
  return (
    <>
      <Button variant="ghost" className={className} disabled={pending} onClick={() => void open()}>
        個人情報を消去
      </Button>
      {preview && (
        <EraseDialog
          open={asking}
          preview={preview}
          close={() => setAsking(false)}
          done={() => {
            show(preview);
            setAsking(false);
            router.replace("/customers/" + id);
          }}
        />
      )}
    </>
  );
}
export function EraseDialog({
  open,
  preview,
  close,
  done,
}: {
  open: boolean;
  preview: Preview;
  close: () => void;
  done: () => void;
}) {
  const [name, setName] = useState("");
  const { pending, track, status } = useRowStatus();
  const c = preview.counts;
  const remove = [
    ["顧客の個人情報", c.customers],
    ["連絡先", c.contacts],
    ["対応の内容", c.records],
    ["直す前の内容", c.versions],
    ["予定の内容", c.tasks],
    ["案件の件名・メモ・補足", c.deals],
    ["受注の件名・番号・メモ", c.orders],
    ["原価の内容", c.items],
    ["工数のメモ", c.hours],
    ["統合の前の値", c.merges],
    ["取り込みで補った値", c.fills],
    ["顧客のフォルダの資料", c.files],
  ];
  const keep = [
    ["顧客の区分・担当", c.customers],
    ["対応の日時・種別", c.records],
    ["予定の期日", c.tasks],
    ["案件のフェーズ・金額・日付", c.deals],
    ["工数の時間", c.hours],
    ["書類", c.documents],
    ["ほかの場所の資料", c.links],
    ["取引", c.entries],
    ["取引先の台帳", preview.partner ? 1 : 0],
  ];
  return (
    <ConfirmDialog
      open={open}
      variant="danger"
      title="個人情報を消去"
      confirmLabel="個人情報を消去する"
      confirmDisabled={name !== preview.name}
      onCancel={() => {
        setName("");
        close();
      }}
      pending={pending}
      error={status.state === "error" ? status.message : null}
      onConfirm={() => {
        void track(() =>
          eraseAction({ id: preview.id, expectedRevision: preview.expectedRevision, name }),
        ).then((r) => {
          if (r.ok) done();
        });
      }}
    >
      <div className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        {[remove, keep].map((rows, i) => (
          <section key={i}>
            <h3 className="font-bold">{i ? "残す物" : "消す物"}</h3>
            <ul>
              {rows
                .filter(([, count]) => count)
                .map(([label, count]) => (
                  <li key={label} className="flex justify-between gap-2">
                    <span>{label}</span>
                    <span className="shrink-0">{count} 件</span>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
      {preview.partner && <p>取引先「{preview.partner}」の台帳と請求書は残ります</p>}
      <p className="my-2 font-bold text-danger">元に戻せません</p>
      <label className="grid gap-1">
        顧客の名前「{preview.name}」を入力
        <Input autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
    </ConfirmDialog>
  );
}
