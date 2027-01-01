import { getBranding } from "@niho-finance/db";
import { cache } from "react";
import { db } from "./data";

export const loadBranding = cache(async () => getBranding(await db()));
