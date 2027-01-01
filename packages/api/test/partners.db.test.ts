// Requires features: invoicing
/** The API over the test database: 27-platform §5, with partners as the first thing it writes. */
import { randomUUID } from "node:crypto";
import {
  createPartner,
  decidePartnerDuplicate,
  eraseIntegrationResponses,
  integrationActor,
  issueIntegrationKey,
  revokeIntegrationKey,
  setIntegrationActive,
  updateIntegration,
  type PrismaClient,
} from "@niho-finance/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { defineOperation } from "../src/operation";
import { runOperation } from "../src/run";
import { countRows, newIntegration, setExternalApi, testApi } from "./support/api";

const SCOPES = ["partners:read", "partners:write"];
const options = { actor: "owner@example.com" };
const DAY_MS = 86_400_000;

describe.skipIf(!hasTestDatabase)("API: 取引先", () => {
  let db: PrismaClient;
  let integration: { id: string; key: string };
  let api: ReturnType<typeof testApi>;
  const partnersBefore = new Set<string>();

  beforeAll(async () => {
    db = testPrisma();
    for (const { id } of await db.partner.findMany({ select: { id: true } })) {
      partnersBefore.add(id);
    }
    await setExternalApi(db, true);
    integration = await newIntegration(db, "架空の基幹システム", SCOPES);
    api = testApi(db);
    api.useKey(integration.key);
  });

  // The other test files count the partners of the seed and look at the features.
  afterAll(async () => {
    const added = { id: { notIn: [...partnersBefore] } };
    await db.partner.deleteMany({ where: { ...added, mergedIntoId: { not: null } } });
    await db.partner.deleteMany({ where: added });
    await setExternalApi(db, false);
  });

  const nextNumber = () => `C-${randomUUID()}`;

  describe("登録と読み取り", () => {
    it("科目・セグメントをコードで受けてコードで返し、連携先の操作として記録する", async () => {
      const externalId = nextNumber();
      const created = await api.call("POST", "/partners", {
        body: {
          name: "架空商店",
          kind: "customer",
          externalId,
          defaultAccountCode: "5330",
          defaultSegmentCode: "kamakura",
          defaultTaxCategoryCode: "purchase_10",
        },
      });
      expect(created.status).toBe(201);
      expect(created.headers.get("cache-control")).toBe("no-store");
      expect(created.body).toMatchObject({
        name: "架空商店",
        kind: "customer",
        externalId,
        nameKana: null,
        defaultAccountCode: "5330",
        defaultSegmentCode: "kamakura",
        defaultTaxCategoryCode: "purchase_10",
        isActive: true,
      });
      const { id } = created.body;
      expect((await api.call("GET", `/partners/${id}`)).body).toEqual(created.body);
      const logs = await db.auditLog.findMany({ where: { entityId: id }, orderBy: { at: "asc" } });
      expect(logs.map(({ actor, action }) => [actor, action])).toEqual([
        [integrationActor(integration.id), "partner.create"],
        [integrationActor(integration.id), "partner.external_id"],
      ]);
    });

    it("送った項目だけを直し、null で消す", async () => {
      const { body } = await api.call("POST", "/partners", {
        body: { name: "架空商店", nameKana: "カクウ", kind: "customer", externalId: nextNumber() },
      });
      const changed = await api.call("PATCH", `/partners/${body.id}`, {
        body: { name: "架空商会", externalId: null },
      });
      expect(changed.status).toBe(200);
      expect(changed.body).toMatchObject({
        name: "架空商会",
        nameKana: "カクウ",
        externalId: null,
      });
      const cleared = await api.call("PATCH", `/partners/${body.id}`, { body: { nameKana: null } });
      expect(cleared.body).toMatchObject({ name: "架空商会", nameKana: null });
    });

    it("一覧を先方の番号・更新日時で絞り、続きを after で読む", async () => {
      const since = new Date().toISOString();
      const ids: string[] = [];
      for (const name of ["架空 A", "架空 B", "架空 C"]) {
        const externalId = nextNumber();
        const { body } = await api.call("POST", "/partners", {
          body: { name, kind: "other", externalId },
        });
        ids.push(body.id);
        const found = await api.call("GET", `/partners?externalId=${externalId}`);
        expect(found.body).toMatchObject({ items: [{ id: body.id, name }], next: null });
      }
      const first = await api.call("GET", `/partners?updatedFrom=${since}&limit=2`);
      expect(first.body.items.map((item: { id: string }) => item.id)).toEqual(ids.slice(0, 2));
      const second = await api.call(
        "GET",
        `/partners?updatedFrom=${since}&limit=2&after=${first.body.next}`,
      );
      expect(second.body).toMatchObject({ items: [{ id: ids[2] }], next: null });
      expect((await api.call("GET", `/partners?externalId=${nextNumber()}`)).body).toEqual({
        items: [],
        next: null,
      });
      expect((await api.call("GET", "/partners?name=架空")).status).toBe(400);
    });

    it("先方の番号だけの変更・解除も、更新日時の絞り込みで見つかる", async () => {
      const { body } = await api.call("POST", "/partners", {
        body: { name: "架空 番号", kind: "other", externalId: nextNumber() },
      });
      for (const externalId of [nextNumber(), null]) {
        const since = new Date().toISOString();
        await api.call("PATCH", `/partners/${body.id}`, { body: { externalId } });
        const changed = await api.call("GET", `/partners?updatedFrom=${since}`);
        expect(changed.body.items).toMatchObject([{ id: body.id, externalId }]);
      }
    });

    it("無い取引先は 404、業務の検査は画面と同じ文で断る", async () => {
      expect((await api.call("GET", "/partners/nope")).body).toMatchObject({
        status: 404,
        code: "not_found",
      });
      const unnamed = await api.call("POST", "/partners", { body: { name: " ", kind: "other" } });
      expect(unnamed.status).toBe(400);
      expect(unnamed.body.errors).toEqual([{ field: "name", message: "名前を入力してください" }]);
      const noAccount = await api.call("POST", "/partners", {
        body: { name: "架空商店", kind: "other", defaultAccountCode: "0000" },
      });
      expect(noAccount.status).toBe(422);
      expect(noAccount.body).toMatchObject({
        code: "rejected",
        detail: "科目のコードが見つかりません",
        errors: [{ field: "defaultAccountCode", message: "科目のコードが見つかりません" }],
      });
    });
  });

  describe("二重登録の防止", () => {
    it("同じキーの送り直しは 1 件で、同じ応答を返す", async () => {
      const once = randomUUID();
      const first = await api.call("POST", "/partners", {
        once,
        body: { name: "架空商店", kind: "customer" },
      });
      const before = await countRows(db);
      // The order of the keys is not part of the request.
      const again = await api.call("POST", "/partners", {
        once,
        body: { kind: "customer", name: "架空商店" },
      });
      expect(again.status).toBe(201);
      expect(again.body).toEqual(first.body);
      expect(first.headers.get("idempotency-replayed")).toBeNull();
      expect(again.headers.get("idempotency-replayed")).toBe("true");
      expect(await countRows(db)).toEqual(before);
    });

    it("同じキーで本文・対象・操作のどれかが違えば 409", async () => {
      const once = randomUUID();
      const body = { name: "架空商店", kind: "customer" };
      const a = nextNumber();
      const b = nextNumber();
      const first = await api.call("PUT", `/partners/external/${a}`, { once, body });
      expect(first.status).toBe(200);
      const before = await countRows(db);
      for (const other of [
        await api.call("PUT", `/partners/external/${a}`, { once, body: { ...body, name: "別" } }),
        await api.call("PUT", `/partners/external/${b}`, { once, body }),
        await api.call("POST", "/partners", { once, body: { ...body, externalId: a } }),
      ]) {
        expect(other.status).toBe(409);
        expect(other.body.code).toBe("idempotency_mismatch");
      }
      expect(await countRows(db)).toEqual(before);
      // Another 連携先 may use the same key.
      const other = await newIntegration(db, "別の連携先", SCOPES);
      const elsewhere = await api.call("POST", "/partners", { key: other.key, once, body });
      expect(elsewhere.status).toBe(201);
    });

    it("同時に送っても 1 件", async () => {
      const once = randomUUID();
      const before = await countRows(db);
      const answers = await Promise.all(
        Array.from({ length: 3 }, () =>
          api.call("POST", "/partners", { once, body: { name: "同時", kind: "customer" } }),
        ),
      );
      expect(answers.map(({ status }) => status)).toEqual([201, 201, 201]);
      expect(new Set(answers.map(({ body }) => body.id)).size).toBe(1);
      const after = await countRows(db);
      expect(after.partners).toBe(before.partners + 1);
      expect(after.requests).toBe(before.requests + 1);
    });

    it("書き込みの後で断ったら何も残らず、直して同じキーで通る", async () => {
      const taken = nextNumber();
      const owner = await api.call("POST", "/partners", {
        body: { name: "番号の持ち主", kind: "other", externalId: taken },
      });
      const target = await api.call("POST", "/partners", {
        body: { name: "変更前", kind: "other" },
      });
      const before = await countRows(db);
      const once = randomUUID();
      // The name is written first, then the number is refused.
      const refused = await api.call("PATCH", `/partners/${target.body.id}`, {
        once,
        body: { name: "変更後", externalId: taken },
      });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({
        code: "duplicate_external_id",
        existingId: owner.body.id,
      });
      expect(await countRows(db)).toEqual(before);
      expect((await api.call("GET", `/partners/${target.body.id}`)).body).toEqual(target.body);
      const fixed = await api.call("PATCH", `/partners/${target.body.id}`, {
        once,
        body: { name: "変更後", externalId: nextNumber() },
      });
      expect(fixed.status).toBe(200);
      expect(fixed.headers.get("idempotency-replayed")).toBeNull();
    });

    it("書き込みの後の想定外の失敗・約束と違う出力でも、何も残らない", async () => {
      const caller = {
        integrationId: integration.id,
        scopes: SCOPES,
        keyId: "",
        keyLastUsedAt: new Date(),
      };
      const failing = (after: () => { id: string }) =>
        defineOperation({
          name: "test.fail",
          summary: "",
          method: "POST",
          path: "/test",
          status: 201,
          scope: "partners:write",
          access: "accountant",
          feature: null,
          entity: "partner",
          input: z.strictObject({}),
          output: z.object({ id: z.string() }),
          run: async (tx, _input, context) => {
            await createPartner(tx, { name: "残らない", kind: "other" }, context);
            return after();
          },
        });
      const before = await countRows(db);
      const call = { caller, readInput: () => ({}), idempotencyKey: "k", now: new Date() };
      const broken = failing(() => {
        throw new Error("lost connection");
      });
      await expect(runOperation(db, broken, call)).rejects.toThrow("lost connection");
      const wrong = failing(() => ({ id: 1 }) as unknown as { id: string });
      await expect(runOperation(db, wrong, call)).rejects.toThrow(TypeError);
      expect(await countRows(db)).toEqual(before);
    });

    it("30 日を過ぎた送り直しには、作った物の ID だけを返す", async () => {
      const once = randomUUID();
      const body = { name: "架空商店", kind: "customer" };
      const first = await api.call("POST", "/partners", { once, body });
      const now = Date.now();
      await eraseIntegrationResponses(db, new Date(now + 29 * DAY_MS));
      expect((await api.call("POST", "/partners", { once, body })).body).toEqual(first.body);
      expect(await eraseIntegrationResponses(db, new Date(now + 31 * DAY_MS))).toBeGreaterThan(0);
      expect(await eraseIntegrationResponses(db, new Date(now + 31 * DAY_MS))).toBe(0);
      const before = await countRows(db);
      const late = await api.call("POST", "/partners", { once, body });
      expect(late.status).toBe(201);
      expect(late.body).toEqual({ id: first.body.id });
      expect(await countRows(db)).toEqual(before);
    });

    it("Idempotency-Key の無い書き込みは 400", async () => {
      const before = await countRows(db);
      for (const once of [null, "x".repeat(201)]) {
        const answer = await api.call("POST", "/partners", {
          once,
          body: { name: "架空商店", kind: "customer" },
        });
        expect(answer.status).toBe(400);
      }
      expect(await countRows(db)).toEqual(before);
    });
  });

  describe("キーと権限", () => {
    it("保存した応答があっても、いま許していない要求は断り、何も書かない", async () => {
      const own = await newIntegration(db, "止める連携先", SCOPES);
      const second = await issueIntegrationKey(db, own.id, options);
      const once = randomUUID();
      const body = { name: "架空商店", kind: "customer" };
      const send = (key = own.key) => api.call("POST", "/partners", { key, once, body });
      const kept = await send();
      expect(kept.status).toBe(201);

      async function expectRefused(status: number, code: string, key?: string) {
        const before = await countRows(db);
        const answer = await send(key);
        expect([answer.status, answer.body.code]).toEqual([status, code]);
        expect(answer.body).not.toHaveProperty("id");
        expect(await countRows(db)).toEqual(before);
      }

      const keys = await db.integrationKey.findMany({
        where: { integrationId: own.id },
        orderBy: { createdAt: "asc" },
      });
      await revokeIntegrationKey(db, { integrationId: own.id, keyId: keys[0]!.id }, options);
      await expectRefused(401, "invalid_key");
      // The other key of the same 連携先 gets the kept answer.
      expect((await send(second)).body).toEqual(kept.body);

      await updateIntegration(
        db,
        { id: own.id, name: "止める連携先", scopes: ["partners:read"] },
        options,
      );
      await expectRefused(403, "insufficient_scope", second);
      await updateIntegration(db, { id: own.id, name: "止める連携先", scopes: SCOPES }, options);

      await setExternalApi(db, false);
      await expectRefused(403, "feature_disabled", second);
      await setExternalApi(db, true);

      await setIntegrationActive(db, { id: own.id, isActive: false }, options);
      await expectRefused(401, "invalid_key", second);
      await setIntegrationActive(db, { id: own.id, isActive: true }, options);
      expect((await send(second)).body).toEqual(kept.body);
    });

    it("断る理由があるうちは、入力を読まない", async () => {
      const reader = await newIntegration(db, "読み取りだけ", ["partners:read"]);
      const answer = await api.call("POST", "/partners", { key: reader.key, body: "{broken" });
      expect(answer.body.code).toBe("insufficient_scope");
      expect((await api.call("GET", "/accounts", { key: reader.key })).status).toBe(403);
      const [used] = await db.integrationKey.findMany({ where: { integrationId: reader.id } });
      expect(used?.lastUsedAt).not.toBeNull();
    });

    it("キーの全文は、DB のどの表にも、記録する行にも無い", async () => {
      const secret = integration.key.slice("nf_".length);
      const tables = await db.$queryRaw<{ name: string }[]>`
        SELECT table_name AS "name" FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`;
      expect(tables.length).toBeGreaterThan(50);
      for (const { name } of tables) {
        const [row] = await db.$queryRawUnsafe<{ found: boolean }[]>(
          `SELECT EXISTS (SELECT 1 FROM "${name}" AS t WHERE strpos(t::text, $1) > 0) AS "found"`,
          secret,
        );
        expect(row?.found, name).toBe(false);
      }
      expect(api.records.length).toBeGreaterThan(0);
      const logged = JSON.stringify(api.records);
      for (const text of [secret, "架空", "externalId", "C-"]) expect(logged).not.toContain(text);
      expect(Object.keys(api.records[0]!).sort()).toEqual([
        "integrationId",
        "ms",
        "operation",
        "status",
      ]);
    });
  });

  describe("先方の番号", () => {
    it("PUT は無ければ作り、あれば直す", async () => {
      const path = `/partners/external/${nextNumber()}`;
      const made = await api.call("PUT", path, { body: { name: "一回目", kind: "customer" } });
      const changed = await api.call("PUT", path, { body: { name: "二回目", kind: "both" } });
      expect(changed.body).toMatchObject({ id: made.body.id, name: "二回目", kind: "both" });
    });

    it("PUT を別のキーで同時に送っても 1 件", async () => {
      const path = `/partners/external/${nextNumber()}`;
      const answers = await Promise.all(
        ["一つ目", "二つ目"].map((name) =>
          api.call("PUT", path, { body: { name, kind: "customer" } }),
        ),
      );
      expect(answers.map(({ status }) => status)).toEqual([200, 200]);
      expect(answers[0]!.body.id).toBe(answers[1]!.body.id);
    });

    it("PATCH で番号を外している間の PUT は、確定後に新しい取引先を作る", async () => {
      const externalId = nextNumber();
      const path = `/partners/external/${externalId}`;
      const original = await api.call("PUT", path, {
        body: { name: "元の商店", kind: "customer" },
      });
      const originalPath = `/partners/${original.body.id}`;
      let putting!: ReturnType<typeof api.call>;
      await db.$transaction(
        async (tx) => {
          const patch = await testApi(tx).call("PATCH", originalPath, {
            key: integration.key,
            body: { externalId: null },
          });
          expect(patch.status).toBe(200);
          putting = api.call("PUT", path, { body: { name: "新しい商店", kind: "customer" } });
          await expect
            .poll(
              async () => {
                const [row] = await tx.$queryRaw<{ waiting: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_locks
              WHERE locktype = 'advisory' AND NOT granted
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
            ) AS waiting`;
                return row?.waiting;
              },
              { timeout: 5000 },
            )
            .toBe(true);
        },
        { timeout: 10000 },
      );
      const created = await putting;
      expect(created.status).toBe(200);
      expect(created.body.id).not.toBe(original.body.id);
      expect(created.body).toMatchObject({ name: "新しい商店", externalId });
      expect((await api.call("GET", originalPath)).body).toMatchObject({
        id: original.body.id,
        name: "元の商店",
        externalId: null,
      });
    });

    it("別の連携先の同じ番号と混ざらない", async () => {
      const other = await newIntegration(db, "もう一つの連携先", SCOPES);
      const externalId = nextNumber();
      const body = { name: "架空商店", kind: "customer", externalId };
      const mine = await api.call("POST", "/partners", { body });
      const theirs = await api.call("POST", "/partners", { key: other.key, body });
      expect(theirs.status).toBe(201);
      expect(theirs.body.id).not.toBe(mine.body.id);
      const seen = await api.call("GET", `/partners/${mine.body.id}`, { key: other.key });
      expect(seen.body.externalId).toBeNull();
      const found = await api.call("GET", `/partners?externalId=${externalId}`, { key: other.key });
      expect(found.body.items).toMatchObject([{ id: theirs.body.id }]);
    });

    it("使えない文字を断る", async () => {
      const body = { name: "架空商店", kind: "customer" };
      const before = await countRows(db);
      for (const externalId of ["架空商店", "a@example.com", "a b", "a/b", "x".repeat(101), ""]) {
        const answer = await api.call("POST", "/partners", { body: { ...body, externalId } });
        expect(answer.body, externalId).toMatchObject({
          code: "invalid_request",
          errors: [{ field: "externalId" }],
        });
      }
      for (const inPath of ["%E6%9E%B6%E7%A9%BA", "a%20b", "a%2Fb", "%E0"]) {
        const answer = await api.call("PUT", `/partners/external/${inPath}`, { body });
        expect(answer.status, inPath).toBe(400);
      }
      expect(await countRows(db)).toEqual(before);
    });

    it("統合した取引先の番号は、残った取引先を指す", async () => {
      const [oldNumber, newNumber, later] = [nextNumber(), nextNumber(), nextNumber()];
      const same = { name: "架空統合商店", nameKana: "カクウトウゴウ", kind: "customer" };
      const old = await api.call("POST", "/partners", {
        body: { ...same, externalId: oldNumber },
      });
      const kept = await api.call("POST", "/partners", {
        body: { ...same, externalId: newNumber },
      });
      await decidePartnerDuplicate(db, old.body.id, kept.body.id, "merge", options.actor);
      const byOld = await api.call("GET", `/partners?externalId=${oldNumber}`);
      expect(byOld.body.items).toMatchObject([{ id: kept.body.id, externalId: newNumber }]);
      expect((await api.call("GET", `/partners/${old.body.id}`)).body.id).toBe(kept.body.id);
      const put = await api.call("PUT", `/partners/external/${oldNumber}`, {
        body: { name: "架空 変更後", kind: "customer" },
      });
      expect(put.body).toMatchObject({ id: kept.body.id, name: "架空 変更後" });
      // One number from then on.
      const renumbered = await api.call("PATCH", `/partners/${kept.body.id}`, {
        body: { externalId: later },
      });
      expect(renumbered.body.externalId).toBe(later);
      expect((await api.call("GET", `/partners?externalId=${oldNumber}`)).body.items).toEqual([]);
    });
  });
});
