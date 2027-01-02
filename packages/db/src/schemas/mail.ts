import { type Conversion, fromText, ok, problem } from "../schema-fields";
/** A mail address as the mail form takes it (no display names, no lists inside). */
export const MAIL_ADDRESS_PATTERN = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

/** 宛先 of a mail: addresses separated by commas or spaces, 1 to 5, duplicates dropped. */
export const mailRecipientsField = fromText("宛先", (text): Conversion<string[]> => {
  const list = [...new Set(text.split(/[\s,、;]+/).filter((item) => item !== ""))];
  if (list.length === 0) return problem("宛先のメールアドレスを入れてください");
  if (list.length > 5) return problem("宛先は 5 件までにしてください");
  const bad = list.find((item) => item.length > 254 || !MAIL_ADDRESS_PATTERN.test(item));
  if (bad) return problem(`「${bad}」はメールアドレスの形ではありません。確かめてください`);
  return ok(list);
});

export const mailCcField = fromText("CC", (text): Conversion<string[]> =>
  text === ""
    ? ok([])
    : (() => {
        const result = mailRecipientsField.safeParse(text);
        return result.success
          ? ok(result.data)
          : problem("CC のメールアドレスを 5 件以内で入力してください");
      })(),
).optional();
