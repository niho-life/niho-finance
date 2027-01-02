// @vitest-environment jsdom
import { entriesFilterSchema } from "@niho-finance/db";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { EntriesFilter } from "../app/(app)/entries/_components/entries-filter";
import { detailHref, entriesQuery, listHref } from "../app/(app)/entries/_components/list-query";

it("round-trips the range and evidence through the list, CSV and detail return query", () => {
  const filters = entriesFilterSchema.parse({
    minimum: ["０", "1"],
    maximum: "１２，３４５",
    evidence: "missing",
    page: "2",
  });
  const query = entriesQuery(filters);
  expect(query).toBe("minimum=0&maximum=12345&evidence=missing&page=2");
  const list = new URL(detailHref("entry", query), "https://example.com").searchParams.get("list");
  expect(listHref(list)).toBe(`/entries?${query}`);
  expect(entriesFilterSchema.parse(Object.fromEntries(new URLSearchParams(query)))).toEqual(
    filters,
  );
  expect(
    entriesFilterSchema.parse({ minimum: "-1", maximum: "3.5", evidence: "unknown" }),
  ).toMatchObject({ minimum: null, maximum: null, evidence: null });
});

it("counts a pair of amounts once and validates the numeric fields", () => {
  const period = { from: "2026-11-01", to: "2026-11-30" };
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <EntriesFilter
      values={{
        ...period,
        account: "",
        partner: "",
        segment: "",
        tag: "",
        q: "",
        status: "posted",
        minimum: "0",
        maximum: "12345",
        evidence: "present",
      }}
      presets={{ this_month: period, last_month: period, this_year: null }}
      accounts={[]}
      partners={[]}
      segments={[]}
      tags={[]}
      filtered
    />,
  );
  expect(host.querySelector("summary")?.textContent).toBe("絞り込み（2）");
  expect(host.querySelector<HTMLSelectElement>("[name=evidence]")?.value).toBe("present");
  for (const name of ["minimum", "maximum"]) {
    const field = host.querySelector<HTMLInputElement>(`[name=${name}]`)!;
    expect(field.inputMode).toBe("numeric");
    field.value = "１，２３４";
    expect(field.checkValidity()).toBe(true);
    field.value = "2円";
    expect(field.checkValidity()).toBe(false);
    expect(field.title).toBe("数字で入力してください");
  }
});
