import {
  listFiscalYears,
  listSegments,
  loadCurrentFiscalYear,
  loadSegmentAllocation,
  todayInJapan,
} from "@niho-finance/db";
import { CORPORATE_SEGMENT_CODE } from "@niho-finance/ledger";
import type { Metadata } from "next";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { AllocationForm } from "./allocation-form";
import { SegmentsTable } from "./segments-table";

export const metadata: Metadata = { title: "セグメント" };

export default async function SegmentsPage({ searchParams }: PageProps<"/settings/segments">) {
  const query = await searchParams;
  const prisma = await db();
  const [segments, years, current] = await Promise.all([
    listSegments(prisma),
    listFiscalYears(prisma),
    loadCurrentFiscalYear(prisma, todayInJapan()),
  ]);
  const selected = years.find((year) => String(year.no) === query.fy) ?? current ?? years[0];
  const weights = selected ? await loadSegmentAllocation(prisma, selected.id) : null;
  return (
    <>
      <PageHeader title="セグメント" back={{ href: "/settings", label: "設定" }} />
      <SegmentsTable segments={segments} />
      {selected ? (
        <section id="common-costs" className="mt-6" aria-labelledby="common-costs-heading">
          <h2 id="common-costs-heading" className="mb-2 text-base font-bold">
            共通費の比率
          </h2>
          <form
            method="get"
            action="/settings/segments#common-costs"
            className="flex items-center gap-2"
          >
            <AutoSubmitSelect
              name="fy"
              aria-label="会計期間"
              defaultValue={selected.no}
              className="w-auto"
            >
              {years.map((year) => (
                <option key={year.id} value={year.no}>
                  第 {year.no} 期
                </option>
              ))}
            </AutoSubmitSelect>
            <noscript>
              <Button size="sm" type="submit">
                表示
              </Button>
            </noscript>
          </form>
          <AllocationForm
            key={selected.id}
            year={selected.id}
            segments={segments.filter(
              (segment) =>
                segment.code !== CORPORATE_SEGMENT_CODE &&
                (segment.isActive || weights?.[segment.id] !== undefined),
            )}
            weights={weights ?? {}}
          />
        </section>
      ) : null}
    </>
  );
}
