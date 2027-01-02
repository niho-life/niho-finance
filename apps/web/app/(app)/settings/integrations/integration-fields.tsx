import type { ScopeResource } from "@niho-finance/api";
import { Checkbox, FormField, Input } from "@/components/ui/form";
import type { ActionError } from "@/lib/action-types";

/** 名前 and 権限 of an 連携先, in 登録 and in its page. */
export function IntegrationFields({
  id,
  resources,
  name = "",
  scopes = [],
  error,
}: {
  id: string;
  resources: readonly ScopeResource[];
  name?: string;
  scopes?: readonly string[];
  error: ActionError | null;
}) {
  return (
    <>
      <FormField
        label="名前"
        htmlFor={`${id}-name`}
        required
        error={error?.fieldErrors.name}
        className="max-w-md"
      >
        <Input
          id={`${id}-name`}
          name="name"
          defaultValue={name}
          maxLength={100}
          autoComplete="off"
          placeholder="例: 基幹システム"
        />
      </FormField>
      <fieldset className="min-w-0">
        <legend className="mb-1 text-[12px] font-bold text-muted">
          権限<span className="ml-1 font-normal">必須</span>
        </legend>
        <ul className="border-t border-border">
          {resources.map(({ resource, label, contents, read, write }) => (
            <li
              key={resource}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2"
            >
              <span className="min-w-0 flex-1 basis-40">
                <span className="block text-[14px] font-bold">{label}</span>
                {contents ? <span className="block text-[12px] text-muted">{contents}</span> : null}
              </span>
              <span className="grid grid-cols-[104px_104px]">
                {[
                  { scope: read, verb: "読み取り" },
                  { scope: write, verb: "書き込み" },
                ].map(({ scope, verb }) =>
                  scope ? (
                    <Checkbox
                      key={verb}
                      id={`${id}-${scope}`}
                      name="scopes"
                      value={scope}
                      defaultChecked={scopes.includes(scope)}
                      aria-label={`${label}: ${verb}`}
                      label={verb}
                    />
                  ) : (
                    <span key={verb} />
                  ),
                )}
              </span>
            </li>
          ))}
        </ul>
        {error?.fieldErrors.scopes ? (
          <p role="alert" className="mt-1 text-[12px] font-bold text-danger">
            {error.fieldErrors.scopes}
          </p>
        ) : null}
      </fieldset>
      {error && !error.fieldErrors.name && !error.fieldErrors.scopes ? (
        <p role="alert" className="text-[12px] font-bold text-danger">
          {error.error}
        </p>
      ) : null}
    </>
  );
}
