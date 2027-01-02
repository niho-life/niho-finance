export class OfficeError extends Error {}
export function invalid(): never {
  throw new OfficeError("中身を正しく読めませんでした");
}
export function large(): never {
  throw new OfficeError("大きすぎるため、ここでは開けません");
}
export function checkSize(rows: number, columns: number, cells: number) {
  if (rows > 20000 || columns > 300 || cells > 300000) large();
}
export function clean(value: string) {
  return value.replace(/[^\t\n\r\P{Cc}]|[\p{Cs}\ufffe\uffff]/gu, "");
}
