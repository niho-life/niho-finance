import { checkContract } from "./lib/own/contract";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const entry = await import("./.own/server");
  if ("manifest" in entry) checkContract(entry.manifest);
}
