import { z } from "zod";

const routeSchema = z.object({
  departure: z.string().trim().min(1, "出発を入力してください").max(40),
  arrival: z.string().trim().min(1, "到着を入力してください").max(40),
  direction: z.enum(["one_way", "round_trip"]),
});
export const distanceSchema = routeSchema.extend({
  distanceTenths: z.string().regex(/^[1-9][0-9]{0,9}$/, "距離を入力してください"),
  unitPriceTenths: z.number().int().positive().max(2147483647),
});
export type ExpenseDistance = z.infer<typeof distanceSchema>;

export const transportSchema = routeSchema.extend({
  oneWayFare: z.string().regex(/^[1-9][0-9]{0,8}$/, "片道の運賃を整数で入力してください"),
  purpose: z.string().trim().min(1, "目的を入力してください").max(60),
});
export type ExpenseTransport = z.infer<typeof transportSchema>;

export function transportAmount(input: Pick<ExpenseTransport, "oneWayFare" | "direction">): bigint {
  return BigInt(input.oneWayFare) * (input.direction === "round_trip" ? 2n : 1n);
}
