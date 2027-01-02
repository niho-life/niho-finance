import { getPrismaClient, ownTarget, canHandlePayroll, canHandleCustomers } from "@niho-finance/db";
import { currentUser } from "../authz";
import { declaration } from "./declaration";
import { allowed, publicUser } from "./access";
import { ownValues } from "./values";
import type { Card } from "./server";
import { customerTarget, type Target, type Stored, type Item } from "./items";
import { Fields } from "./fields";
import { OwnCard } from "./boundary";
export function OwnDetail({ on, id }: { on: Target; id: string }) {
  const fields = declaration.items[on];
  const card = declaration.cards.find((c) => c.on === on);
  if (!fields?.length && !card) return null;
  return <Detail on={on} id={id} fields={fields} card={card} />;
}
async function Detail({
  on,
  id,
  fields,
  card,
}: {
  on: Target;
  id: string;
  fields?: readonly Item[];
  card?: Card;
}) {
  const user = await currentUser();
  if (
    user.state !== "registered" ||
    !(customerTarget(on) ? canHandleCustomers(user) : allowed(user, "viewer"))
  )
    return null;
  const identity = publicUser(user);
  if (!identity) return null;
  if (!fields?.length && !allowed(user, card?.access)) return null;
  const db = getPrismaClient();
  const data = fields?.length
    ? await ownValues(db, declaration.items, user, AbortSignal.timeout(15000), on, id).catch(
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
          <OwnCard on={on} props={{ id, user: identity }} />
        </section>
      )}
    </>
  );
}
