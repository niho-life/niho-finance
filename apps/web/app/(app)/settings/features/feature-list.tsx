"use client";

import type { CompanyFeatureKey } from "@niho-finance/db";
import { useId, useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { setCompanyFeatureAction } from "./actions";

export interface FeatureRow {
  key: CompanyFeatureKey;
  label: string;
  /** What it holds, as a list of nouns. */
  contents: string;
  enabled: boolean;
  /** The feature it needs, while that one is off. */
  blockedBy: string | null;
  /** 処理の途中のもの: shown before it is turned off. */
  openCount: number;
}

/** 使う機能 (10 §4.9): one switch per feature, saved as it is pressed. */
export function FeatureList({
  features,
  canEdit,
}: {
  features: readonly FeatureRow[];
  canEdit: boolean;
}) {
  const id = useId();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [saving, setSaving] = useState<{ key: CompanyFeatureKey; enabled: boolean } | null>(null);
  const [confirming, setConfirming] = useState<FeatureRow | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = (feature: FeatureRow, enabled: boolean) => {
    setSaving({ key: feature.key, enabled });
    setError(null);
    start(async () => {
      const result = await setCompanyFeatureAction(feature.key, enabled);
      setSaving(null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setConfirming(null);
      toast(`${feature.label}を${enabled ? "オン" : "オフ"}にしました`);
    });
  };

  return (
    <>
      <ul className="max-w-2xl border-t border-border">
        {features.map((feature) => {
          const checked =
            saving?.key === feature.key
              ? saving.enabled
              : feature.enabled && feature.blockedBy === null;
          return (
            <li
              key={feature.key}
              className="flex min-h-14 items-center gap-4 border-b border-border px-1 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <p className="font-bold">{feature.label}</p>
                <p id={`${id}-${feature.key}`} className="text-[12px] text-muted">
                  {feature.blockedBy
                    ? `${feature.blockedBy}がオンのとき使えます`
                    : feature.contents}
                </p>
              </div>
              <Switch
                checked={checked}
                label={feature.label}
                describedBy={`${id}-${feature.key}`}
                // Not disabled while saving: a disabled button would drop the keyboard focus.
                disabled={!canEdit || feature.blockedBy !== null}
                onCheckedChange={(enabled) => {
                  if (pending) return;
                  if (!enabled && feature.openCount > 0) setConfirming(feature);
                  else save(feature, enabled);
                }}
              />
            </li>
          );
        })}
      </ul>
      {error && !confirming ? (
        <p role="alert" className="mt-2 text-[13px] text-danger">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirming !== null}
        title={`${confirming?.label ?? ""}をオフにしますか`}
        confirmLabel="オフにする"
        pending={pending}
        error={confirming ? error : null}
        onCancel={() => {
          setConfirming(null);
          setError(null);
        }}
        onConfirm={() => confirming && save(confirming, false)}
      >
        <p className="text-[14px]">
          処理の途中のものが {confirming?.openCount.toLocaleString("ja-JP")} 件あります。
        </p>
        <p className="mt-1 text-[13px] text-muted">記録は残り、要対応と検索からは開けます。</p>
      </ConfirmDialog>
    </>
  );
}
