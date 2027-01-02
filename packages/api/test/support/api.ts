import { randomUUID } from "node:crypto";
import {
  createIntegration,
  issueIntegrationKey,
  setCompanyFeature,
  type Db,
  type PrismaClient,
} from "@niho-finance/db";
import { createRequestHandler, type RequestRecord } from "../../src";

const options = { actor: "owner@example.com" };

/** Every part of an answer the tests read. Which of them an answer has is for the tests to check. */
export interface AnswerBody {
  id: string;
  externalId: string | null;
  items: AnswerBody[];
  next: string | null;
  code: string;
  errors?: { field: string; message: string }[];
}

export interface Answer {
  status: number;
  headers: Headers;
  body: AnswerBody;
}

export interface Call {
  /** `null` sends none. */
  key?: string | null;
  /** The Idempotency-Key; a new one unless given. `null` sends none. */
  once?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
  source?: string;
}

/** A handler with its own rate limits, and the records it would log. */
export function testApi(db: Db, now: () => Date = () => new Date()) {
  const records: RequestRecord[] = [];
  const handle = createRequestHandler({ db, now, onAnswer: (record) => records.push(record) });
  let defaultKey: string | null = null;

  async function call(method: string, path: string, options: Call = {}): Promise<Answer> {
    const { key = defaultKey, once = randomUUID(), body, headers = {}, source = "test" } = options;
    const response = await handle(
      new Request(`http://api.test/api/v1${path}`, {
        method,
        headers: {
          ...(key !== null && { Authorization: `Bearer ${key}` }),
          ...(method !== "GET" && once !== null && { "Idempotency-Key": once }),
          ...(body !== undefined && { "Content-Type": "application/json" }),
          ...headers,
        },
        ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
      }),
      source,
    );
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      body: JSON.parse(text || "null") as AnswerBody,
    };
  }

  return {
    call,
    records,
    useKey: (key: string) => {
      defaultKey = key;
    },
  };
}

export async function newIntegration(db: PrismaClient, name: string, scopes: string[]) {
  const id = await createIntegration(db, { name, scopes }, options);
  return { id, key: await issueIntegrationKey(db, id, options) };
}

export function setExternalApi(db: PrismaClient, enabled: boolean) {
  return setCompanyFeature(db, "externalApi", enabled, options);
}

/** What a refused request must leave as it was. */
export async function countRows(db: PrismaClient) {
  return {
    partners: await db.partner.count(),
    audits: await db.auditLog.count(),
    requests: await db.integrationRequest.count(),
    references: await db.externalReference.count(),
  };
}
