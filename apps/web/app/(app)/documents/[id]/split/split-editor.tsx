"use client";

import {
  MAX_SPLIT_PARTS,
  type DocumentSplit,
  type SplitBox,
} from "@niho-finance/reader/document-split";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type KeyboardEvent, type PointerEvent } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { dismissDocumentSplitAction, splitDocumentAction } from "./actions";

const CORNERS = [
  { key: "nw", label: "左上", style: "-top-3 -left-3 cursor-nwse-resize" },
  { key: "ne", label: "右上", style: "-top-3 -right-3 cursor-nesw-resize" },
  { key: "sw", label: "左下", style: "-bottom-3 -left-3 cursor-nesw-resize" },
  { key: "se", label: "右下", style: "-bottom-3 -right-3 cursor-nwse-resize" },
] as const;
type Corner = (typeof CORNERS)[number]["key"];
type Handle = Corner | "move";

interface Box extends SplitBox {
  id: number;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function moveBox(box: Box, dx: number, dy: number, handle: Handle): Box {
  if (handle === "move")
    return {
      ...box,
      x: clamp(box.x + dx, 0, 1 - box.width),
      y: clamp(box.y + dy, 0, 1 - box.height),
    };
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const x = handle.endsWith("w") ? clamp(box.x + dx, 0, right - 0.025) : box.x;
  const y = handle.startsWith("n") ? clamp(box.y + dy, 0, bottom - 0.025) : box.y;
  const nextRight = handle.endsWith("e") ? clamp(right + dx, x + 0.025, 1) : right;
  const nextBottom = handle.startsWith("s") ? clamp(bottom + dy, y + 0.025, 1) : bottom;
  return { ...box, x, y, width: nextRight - x, height: nextBottom - y };
}

export function SplitEditor({
  id,
  pages,
  initial,
}: {
  id: string;
  pages: number | null;
  initial: DocumentSplit | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [broken, setBroken] = useState(false);
  const [boxes, setBoxes] = useState<Box[]>(() =>
    initial?.kind === "photo" ? initial.boxes.map((box, index) => ({ ...box, id: index })) : [],
  );
  const [selected, setSelected] = useState<number | null>(null);
  const [breaks, setBreaks] = useState(() => (initial?.kind === "pdf" ? initial.breaks : []));
  const nextId = useRef(boxes.length);
  const photo = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    box: Box;
    x: number;
    y: number;
    handle: Handle;
    width: number;
    height: number;
  } | null>(null);

  function apply(box: Box) {
    setBoxes((current) => current.map((value) => (value.id === box.id ? box : value)));
  }

  function pointerStart(event: PointerEvent<HTMLElement>, box: Box, handle: Handle) {
    if (pending || event.button !== 0 || !photo.current) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const { width, height } = photo.current.getBoundingClientRect();
    drag.current = { box, x: event.clientX, y: event.clientY, handle, width, height };
    setSelected(box.id);
  }

  function pointerMove(event: PointerEvent<HTMLElement>) {
    const current = drag.current;
    if (!current) return;
    apply(
      moveBox(
        current.box,
        (event.clientX - current.x) / current.width,
        (event.clientY - current.y) / current.height,
        current.handle,
      ),
    );
  }

  function adjust(event: KeyboardEvent<HTMLElement>, box: Box) {
    if (event.target !== event.currentTarget || pending) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      setBoxes((current) => current.filter((value) => value.id !== box.id));
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 0.025 : 0.0125;
    const dx = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
    const dy = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
    apply(moveBox(box, dx, dy, event.shiftKey ? "se" : "move"));
  }

  function add() {
    const next = nextId.current++;
    const offset = 0.06 * (boxes.length % 6);
    setBoxes((current) => [
      ...current,
      { id: next, x: 0.08 + offset, y: 0.1 + offset, width: 0.42, height: 0.47 },
    ]);
    setSelected(next);
    requestAnimationFrame(() => document.getElementById(`split-box-${next}`)?.focus());
  }

  const count = pages ? breaks.length + 1 : boxes.length;
  function save(split: boolean) {
    start(async () => {
      setError("");
      if (split) {
        const values = pages
          ? { kind: "pdf", breaks }
          : {
              kind: "photo",
              boxes: boxes.map(({ id: _id, ...box }) => box),
            };
        const result = await splitDocumentAction(id, values);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        toast(`${result.data.count} 件に分けました`);
      } else {
        const result = await dismissDocumentSplitAction(id);
        if (!result.ok) {
          setError(result.error);
          return;
        }
      }
      router.push("/actions?category=record");
    });
  }

  const preview = `/api/documents/${id}/split-preview`;
  return (
    <div className="max-w-4xl">
      <ConfirmDialog
        open={confirming}
        title={`${count} 件に分けますか`}
        confirmLabel={`${count} 件に分ける`}
        pending={pending}
        error={confirming ? error : null}
        onCancel={() => {
          setConfirming(false);
          setError("");
        }}
        onConfirm={() => save(true)}
      >
        <p>
          分けた {count} 件はそれぞれ証憑になり、要対応の記録に並びます。元のファイルも残ります。
        </p>
      </ConfirmDialog>
      <p className="mb-3 text-[13px] text-muted">
        {pages ? "元の PDF も残ります。" : "元の写真も残ります。"}
      </p>
      {pages ? (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <p className="text-[13px]">次の証憑が始まるページを選びます。</p>
            {pages <= MAX_SPLIT_PARTS ? (
              <Button
                size="sm"
                disabled={pending}
                onClick={() =>
                  setBreaks(Array.from({ length: pages - 1 }, (_, index) => index + 2))
                }
              >
                1 ページずつ分ける
              </Button>
            ) : null}
          </div>
          <ol className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {Array.from({ length: pages }, (_, index) => index + 1).map((page) => (
              <li key={page} className="min-w-0 rounded-card border border-border p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  className="h-28 w-full object-contain"
                  src={`${preview}?page=${page}`}
                  alt=""
                  loading="lazy"
                />
                <p className="text-[13px] font-bold">{page} ページ</p>
                {page > 1 ? (
                  <label className="flex min-h-9 items-center gap-1 text-[12px] text-muted">
                    <input
                      type="checkbox"
                      checked={breaks.includes(page)}
                      disabled={
                        pending || (!breaks.includes(page) && breaks.length >= MAX_SPLIT_PARTS - 1)
                      }
                      aria-label={`${page} ページから別の証憑`}
                      onChange={({ currentTarget }) => {
                        const checked = currentTarget.checked;
                        setBreaks((current) =>
                          checked
                            ? [...current, page].sort((a, b) => a - b)
                            : current.filter((number) => number !== page),
                        );
                      }}
                    />
                    ここから別の証憑
                  </label>
                ) : null}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <>
          <p className="mb-3 text-[13px]">
            枠を動かしてレシートに合わせます。矢印で移動、Shift と矢印で大きさを変更できます。
          </p>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_220px]">
            <div ref={photo} className="relative min-w-0 self-start">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className="block h-auto w-full rounded-card border border-border"
                src={preview}
                alt="分ける前の写真"
                onError={() => setBroken(true)}
              />
              {boxes.map((box, index) => (
                <div
                  key={box.id}
                  id={`split-box-${box.id}`}
                  tabIndex={0}
                  role="group"
                  aria-label={`枠 ${index + 1}`}
                  className={`absolute touch-none border-2 border-dashed ${selected === box.id ? "border-primary" : "border-text"}`}
                  style={{
                    left: `${box.x * 100}%`,
                    top: `${box.y * 100}%`,
                    width: `${box.width * 100}%`,
                    height: `${box.height * 100}%`,
                  }}
                  onFocus={() => setSelected(box.id)}
                  onKeyDown={(event) => adjust(event, box)}
                  onPointerDown={(event) => pointerStart(event, box, "move")}
                  onPointerMove={pointerMove}
                  onPointerUp={() => {
                    drag.current = null;
                  }}
                  onLostPointerCapture={() => {
                    drag.current = null;
                  }}
                >
                  <span className="pointer-events-none absolute top-0 left-1 bg-surface px-1 text-[12px] font-bold">
                    {index + 1}
                  </span>
                  {selected === box.id
                    ? CORNERS.map(({ key, style, label }) => (
                        <span
                          key={key}
                          aria-label={label}
                          className={`absolute z-10 grid size-6 touch-none place-items-center ${style}`}
                          onPointerDown={(event) => pointerStart(event, box, key)}
                        >
                          <span className="size-2 rounded-full border border-text bg-surface" />
                        </span>
                      ))
                    : null}
                </div>
              ))}
            </div>
            <div>
              {broken ? (
                <p role="alert" className="text-sm text-danger">
                  元の写真を表示できませんでした。
                </p>
              ) : null}
              <ol className="mb-2 divide-y divide-border">
                {boxes.map((box, index) => (
                  <li
                    key={box.id}
                    className="flex flex-wrap items-center justify-between gap-1 py-1"
                  >
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => document.getElementById(`split-box-${box.id}`)?.focus()}
                    >
                      枠 {index + 1}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() =>
                        setBoxes((current) => current.filter((value) => value.id !== box.id))
                      }
                    >
                      枠を外す
                    </Button>
                  </li>
                ))}
              </ol>
              <Button
                size="sm"
                disabled={broken || pending || boxes.length >= MAX_SPLIT_PARTS}
                onClick={add}
              >
                枠を足す
              </Button>
            </div>
          </div>
        </>
      )}
      {error && !confirming ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {count < 2 ? (
        <p className="mt-3 text-[13px] text-muted">
          {pages ? "分ける位置を選んでください。" : "枠を 2 つ以上置くと分けられます。"}
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap justify-between gap-2 border-t border-border py-3">
        <Button disabled={pending} onClick={() => save(false)}>
          分けない
        </Button>
        <Button
          variant="primary"
          disabled={pending || broken || count < 2}
          onClick={() => {
            setError("");
            setConfirming(true);
          }}
        >
          {pending ? "処理中" : `${count} 件に分ける`}
        </Button>
      </div>
    </div>
  );
}
