import { actionReturn } from "./action-center-view";

export function transferReturn(value: string | string[] | undefined) {
  if (typeof value !== "string") return undefined;
  if (/^\/(?:expenses|payables(?:\/transfers)?)(?:\?[^#]*)?$/.test(value)) return value;
  return actionReturn(value)?.back.href;
}
