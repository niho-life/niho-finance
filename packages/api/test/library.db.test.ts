// Requires features: library customers deal-profit
import type * as storage from "@niho-finance/storage";
import { describe, expect, it, vi } from "vitest";
import {
  addLibraryFile,
  createIntegration,
  issueIntegrationKey,
  createCustomer,
  openCustomerFolder,
  setLibraryAccess,
  setCompanyFeature,
  newId,
  integrationActor,
} from "@niho-finance/db";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { testApi } from "./support/api";

const files = new Map<string, Uint8Array>();
vi.mock("@niho-finance/storage", async (load) => ({
  ...(await load<typeof storage>()),
  getLibraryStorage: () => ({
    write: (key: string, bytes: Uint8Array) => {
      files.set(key, bytes);
      return Promise.resolve();
    },
    read: (key: string) => Promise.resolve(files.get(key)),
  }),
}));

describe.skipIf(!hasTestDatabase)("資料の API", () => {
  it("閲覧範囲を全操作で守り、書き直しを一度だけ保存する", async () => {
    const rollback = new Error("rollback");
    await expect(
      testPrisma().$transaction(
        async (tx) => {
          const actor = { actor: "owner@example.com" };
          const owner = await tx.user.findUniqueOrThrow({ where: { email: actor.actor } });
          for (const feature of ["externalApi", "customers", "dealProfit", "library"] as const)
            await setCompanyFeature(tx, feature, true, actor);
          const api = testApi(tx);
          const scopes = ["library:read", "library:write"];
          const integration = await createIntegration(tx, { name: "架空の連携先", scopes }, actor);
          api.useKey(await issueIntegrationKey(tx, integration, actor));
          const body = { name: "架空の表.csv", content: "YSxiDQoxLDINCg==" };
          for (const read of ["office", "people"] as const) {
            const { id } = await addLibraryFile(tx, owner, {
              parentId: null,
              file: {
                originalName: body.name,
                byteSize: 10,
                mime: "text/csv",
                storageKey: "library/2027/01/" + newId(),
                sha256: "a".repeat(64),
              },
            });
            await setLibraryAccess(tx, owner, {
              ids: [id],
              access: {
                read,
                edit: read,
                members: read === "people" ? [{ userId: owner.id, canEdit: true }] : [],
              },
            });
            for (const path of ["/library", "/library?q=架空"])
              expect((await api.call("GET", path)).body.items).not.toContainEqual(
                expect.objectContaining({ id }),
              );
            for (const suffix of ["", "/file"])
              expect((await api.call("GET", "/library/" + id + suffix)).status).toBe(404);
            expect((await api.call("POST", "/library/" + id + "/versions", { body })).status).toBe(
              404,
            );
          }
          const customer = await createCustomer(tx, { name: "架空商店", kind: "company" }, actor);
          const folder = await openCustomerFolder(tx, owner, { customerId: customer.id });
          const path = "/library/" + folder.id;
          expect((await api.call("GET", path)).status).toBe(404);
          expect(
            (await api.call("POST", "/library/files", { body: { ...body, folderId: folder.id } }))
              .status,
          ).toBe(404);
          const deals = await createIntegration(
            tx,
            { name: "架空の案件連携", scopes: [...scopes, "deals:read"] },
            actor,
          );
          api.useKey(await issueIntegrationKey(tx, deals, actor));
          expect((await api.call("GET", path)).status).toBe(200);
          const send = () =>
            api.call("POST", "/library/files", {
              body: { ...body, customerId: customer.id },
              once: "report-1",
            });
          const created = await send();
          expect(created.status).toBe(201);
          expect((await send()).body).toEqual(created.body);
          expect(
            await tx.libraryItem.count({ where: { parentId: folder.id, name: body.name } }),
          ).toBe(1);
          const id = created.body.id;
          expect(await tx.libraryItem.findUnique({ where: { id } })).toMatchObject({
            createdById: owner.id,
          });
          expect(
            await tx.auditLog.findFirst({ where: { entityId: id, action: "library.create" } }),
          ).toMatchObject({ actor: integrationActor(deals) });
          expect((await api.call("GET", "/library/" + id + "/file")).body).toMatchObject({
            content: body.content,
          });
          await setCompanyFeature(tx, "library", false, actor);
          expect((await api.call("GET", "/library")).body.code).toBe("feature_disabled");
          throw rollback;
        },
        { timeout: 30000 },
      ),
    ).rejects.toBe(rollback);
  });
});
