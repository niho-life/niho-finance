import { describe, it, expect } from "vitest";
import { contractDeadline, settledAtEntry, type ContractTerm } from "../src/contract-rules";

const term: ContractTerm = {
  startsOn: null,
  endsOn: "2024-02-29",
  renewal: "auto",
  renewMonths: 12,
  noticeValue: null,
  noticeUnit: null,
  confirmedThrough: null,
  endedOn: null,
};

describe("契約の期限", () => {
  it("うるう年と月末を満了の翌日から数える", () => {
    expect(contractDeadline(term, "2025-02-28").periodEnd).toBe("2025-02-28");
    expect(contractDeadline(term, "2025-03-01").periodEnd).toBe("2026-02-28");
    expect(contractDeadline(term, "2028-02-29").periodEnd).toBe("2028-02-29");
    const monthly: ContractTerm = { ...term, endsOn: "2025-01-31", renewMonths: 1 };
    expect(contractDeadline(monthly, "2025-02-01").periodEnd).toBe("2025-02-28");
    expect(contractDeadline(monthly, "2025-03-01").periodEnd).toBe("2025-03-31");
    expect(contractDeadline({ ...monthly, endsOn: "2025-01-30" }, "2025-03-01").periodEnd).toBe(
      "2025-03-30",
    );
  });
  it("月と日の申し出、30日前と期限後、確認後の次の期限", () => {
    const notice: ContractTerm = {
      ...term,
      endsOn: "2027-03-31",
      noticeValue: 3,
      noticeUnit: "month",
    };
    expect(contractDeadline(notice, "2026-11-30")).toMatchObject({
      state: "active",
      deadline: "2026-12-31",
    });
    expect(contractDeadline(notice, "2026-12-01").state).toBe("review");
    expect(contractDeadline(notice, "2027-03-31").state).toBe("review");
    expect(contractDeadline(notice, "2027-04-01").state).toBe("active");
    expect(
      contractDeadline({ ...notice, noticeUnit: "day", noticeValue: 7 }, "2027-03-24").deadline,
    ).toBe("2027-03-24");
    const done: ContractTerm = { ...notice, confirmedThrough: "2027-03-31" };
    expect(contractDeadline(done, "2027-01-01")).toEqual({
      state: "active",
      periodEnd: "2027-03-31",
      deadline: "2027-12-31",
      settles: "2028-03-31",
    });
    expect(contractDeadline(done, "2027-12-01").state).toBe("review");
  });
  it("更新しない契約は満了後も確認待ち、終了予定は当日まで", () => {
    const fixed: ContractTerm = { ...term, renewal: "none", renewMonths: null };
    expect(contractDeadline(fixed, "2024-03-01")).toEqual({
      state: "review",
      periodEnd: "2024-02-29",
      deadline: "2024-02-29",
      settles: null,
    });
    const ended: ContractTerm = { ...fixed, endedOn: "2024-03-01" };
    expect(contractDeadline(ended, "2024-03-01").state).toBe("ending");
    expect(contractDeadline(ended, "2024-03-02").state).toBe("ended");
  });
  it("期限なしでも終わる日を扱える", () => {
    const open: ContractTerm = { ...term, endsOn: null, renewal: "open", renewMonths: null };
    expect(contractDeadline(open, "2027-01-01")).toEqual({
      state: "active",
      periodEnd: null,
      deadline: null,
      settles: null,
    });
    expect(contractDeadline({ ...open, endedOn: "2026-12-31" }, "2027-01-01").state).toBe("ended");
  });
  it("終わる日を入れた契約は、その日までを期間とし、期限を出さない", () => {
    expect(contractDeadline({ ...term, endedOn: "2027-06-30" }, "2027-01-01")).toEqual({
      state: "ending",
      periodEnd: "2027-06-30",
      deadline: null,
      settles: null,
    });
  });
  it("申し出が更新の期間と同じ長さでも、確認すると次へ進む", () => {
    const early: ContractTerm = {
      ...term,
      endsOn: "2027-12-31",
      noticeValue: 12,
      noticeUnit: "month",
      confirmedThrough: "2027-12-31",
    };
    const review = contractDeadline(early, "2027-12-01");
    expect(review).toEqual({
      state: "review",
      periodEnd: "2027-12-31",
      deadline: "2027-12-31",
      settles: "2028-12-31",
    });
    expect(
      contractDeadline({ ...early, confirmedThrough: review.settles }, "2027-12-01"),
    ).toMatchObject({ state: "active", deadline: "2028-12-31", settles: "2029-12-31" });
  });
  it("登録したときに過ぎている期限は確かめず、次の期限から始める", () => {
    const late: ContractTerm = {
      ...term,
      endsOn: "2027-03-31",
      noticeValue: 6,
      noticeUnit: "month",
    };
    expect(settledAtEntry(late, "2026-09-30")).toBeNull();
    expect(settledAtEntry(late, "2026-10-01")).toBe("2027-03-31");
    expect(
      contractDeadline({ ...late, confirmedThrough: "2027-03-31" }, "2026-10-01"),
    ).toMatchObject({ state: "active", periodEnd: "2027-03-31", deadline: "2027-09-30" });
    expect(settledAtEntry({ ...late, noticeValue: 30 }, "2026-10-01")).toBe("2029-03-31");
    const fixed: ContractTerm = { ...term, renewal: "none", renewMonths: null };
    expect(settledAtEntry(fixed, "2027-01-01")).toBeNull();
  });
  it("3か月より短い更新は、長い初めの期間の期限だけを確かめる", () => {
    const monthly: ContractTerm = { ...term, endsOn: "2027-01-31", renewMonths: 1 };
    const quiet = { state: "active", periodEnd: "2027-01-31", deadline: null, settles: null };
    expect(contractDeadline(monthly, "2027-01-20")).toEqual(quiet);
    expect(contractDeadline({ ...monthly, startsOn: "2027-01-01" }, "2027-01-20")).toEqual(quiet);
    expect(contractDeadline({ ...monthly, renewMonths: 3 }, "2027-01-20").state).toBe("review");
    const long: ContractTerm = { ...monthly, startsOn: "2026-02-01" };
    expect(contractDeadline(long, "2027-01-20")).toMatchObject({
      state: "review",
      deadline: "2027-01-31",
    });
    for (const after of [
      contractDeadline({ ...long, confirmedThrough: "2027-01-31" }, "2027-01-20"),
      contractDeadline(long, "2027-02-10"),
    ])
      expect(after).toMatchObject({ state: "active", deadline: null });
  });
});
