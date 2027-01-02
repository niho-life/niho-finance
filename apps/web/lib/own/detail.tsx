import { getPrismaClient, ownTarget, canHandlePayroll } from "@niho-finance/db";
import { currentUser } from "../authz";
import { approvedRelease, type Release } from "./declaration";
import { allowed, publicUser, frameConfig } from "./access";
import { ownValues } from "./values";
import type { Card } from "./server";
import type { Target, Stored, Item } from "./items";
import { Fields } from "./fields";
import { OwnFrame } from "./boundary";
export function OwnDetail({ on, id }: { on: Target; id: string }) {
  const own = approvedRelease();
  if (!own) return null;
  const fields = own.manifest.items[on];
  const card = own.manifest.cards.find((c) => c.on === on);
  if (!fields?.length && !card) return null;
  return <Detail own={own} on={on} id={id} fields={fields} card={card} />;
}
async function Detail({
  own,
  on,
  id,
  fields,
  card,
}: {
  on: Target;
  id: string;
  own: Release;
  fields?: readonly Item[];
  card?: Card;
}) {
  const user = await currentUser();
  if (user.state !== "registered" || !allowed(user, "viewer")) return null;
  const identity = publicUser(user);
  const config = frameConfig(user);
  if (!identity) return null;
  if (!fields?.length && !allowed(user, card?.access)) return null;
  const db = getPrismaClient();
  const data = fields?.length
    ? await ownValues(db, own.manifest.items, user, AbortSignal.timeout(15000), on, id).catch(
        () => null,
      )
    : null;
  if (
    fields?.length
      ? !data
      : (await ownTarget(db, on, id, canHandlePayroll(user), false)) === undefined
  )
    return null;
  return (
    <>
      {data && fields && (
        <Fields
          hash={own.hash}
          key={id}
          on={on}
          id={id}
          fields={fields}
          initial={data.values as Stored}
          editable={data.editable}
        />
      )}
      {card && allowed(user, card.access) && (
        <section className="mt-6 space-y-3">
          <h2 className="text-[15px] font-bold">{card.title}</h2>
          {config && (
            <OwnFrame
              kind="card"
              name={on}
              title={card.title}
              config={config}
              props={{ id, user: identity }}
            />
          )}
        </section>
      )}
    </>
  );
}
