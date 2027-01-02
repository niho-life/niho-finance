import type { ExpenseTaxRate } from "./payables";

export function distanceAmount(input: {
  distanceTenths: string;
  unitPriceTenths: number;
  direction: "one_way" | "round_trip";
}): bigint {
  const trips = input.direction === "round_trip" ? 2n : 1n;
  return (BigInt(input.distanceTenths) * BigInt(input.unitPriceTenths) * trips) / 100n;
}

export function tenthsText(value: string | number): string {
  const digits = String(value).padStart(2, "0");
  return digits.slice(0, -1) + "." + digits.slice(-1);
}

export function parseTenths(value: string): string {
  if (!/^\d{1,9}(?:\.\d)?$/.test(value)) return "";
  const [whole, fraction = "0"] = value.split(".");
  return BigInt(whole + fraction).toString();
}

export function expenseLineDetails(line: {
  taxRate?: ExpenseTaxRate | undefined;
  registration?: "registered" | "none" | "unknown" | undefined;
  registrationNumber?: string | null | undefined;
  distance?:
    | {
        departure: string;
        arrival: string;
        direction: "one_way" | "round_trip";
        distanceTenths: string;
        unitPriceTenths: number;
      }
    | undefined;
}): string {
  const details: string[] = [];
  if (line.taxRate && line.taxRate !== "none") details.push("税率 " + line.taxRate + "%");
  if (line.registration) {
    const label =
      line.registration === "registered" ? "あり" : line.registration === "none" ? "なし" : "不明";
    details.push(
      "登録番号 " + ((line.registration === "registered" && line.registrationNumber) || label),
    );
  }
  if (line.distance) {
    const { departure, arrival, direction, distanceTenths, unitPriceTenths } = line.distance;
    details.push(
      departure +
        " → " +
        arrival +
        " " +
        (direction === "round_trip" ? "往復" : "片道") +
        " " +
        tenthsText(distanceTenths) +
        " km × " +
        tenthsText(unitPriceTenths) +
        " 円/km",
    );
  }
  return details.join(" · ");
}
