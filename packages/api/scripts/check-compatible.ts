import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

interface Schema {
  type?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  required?: string[];
  enum?: string[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  $ref?: string;
}
interface Parameter {
  in: string;
  name: string;
  required?: boolean;
  schema: Schema;
  $ref?: string;
}
interface Content {
  content: Record<string, { schema: Schema }>;
}
interface Operation {
  operationId: string;
  parameters: Parameter[];
  requestBody?: Content;
  responses: Record<string, Content>;
}
interface Document {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema>; parameters: Record<string, Parameter> };
}

export function incompatible(before: Document, after: Document) {
  const changes: string[] = [];
  function compare(old: Schema, current: Schema | undefined, at: string, input: boolean) {
    if (!current) {
      changes.push(at + " removed");
      return;
    }
    if (old.type !== current.type || old.$ref !== current.$ref) changes.push(at + " type changed");
    if (input)
      for (const name of current.required ?? [])
        if (!old.required?.includes(name)) changes.push(at + "." + name + " newly required");
    for (const [name, child] of Object.entries(old.properties ?? {}))
      compare(child, current.properties?.[name], at + "." + name, input);
    if (old.items) compare(old.items, current.items, at + "[]", input);
    for (const key of ["anyOf", "oneOf"] as const)
      old[key]?.forEach((item, i) =>
        compare(item, current[key]?.[i], at + "." + key + "[" + i + "]", input),
      );
    for (const value of old.enum ?? [])
      if (!current.enum?.includes(value)) changes.push(at + "." + value + " removed");
  }
  function parameters(old: Parameter[], current: Parameter[], at: string) {
    const key = (p: Parameter) => p.$ref ?? p.in + "." + p.name;
    for (const p of old) {
      const next = current.find((q) => key(q) === key(p));
      if (!next) changes.push(at + "." + key(p) + " removed");
      else if (p.schema) compare(p.schema, next.schema, at + "." + key(p), true);
    }
    for (const p of current)
      if (p.required && !old.some((q) => key(q) === key(p) && q.required))
        changes.push(at + "." + key(p) + " newly required");
  }
  for (const [path, methods] of Object.entries(before.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      const at = method + " " + path;
      const next = after.paths[path]?.[method];
      if (!next || next.operationId !== op.operationId) {
        changes.push(at + " removed");
        continue;
      }
      parameters(op.parameters, next.parameters, at);
      const schema = (body?: Content) => body?.content?.["application/json"]?.schema;
      const input = schema(op.requestBody);
      if (input) compare(input, schema(next.requestBody), at + ".input", true);
      for (const [status, reply] of Object.entries(op.responses)) {
        const output = schema(reply);
        if (output) compare(output, schema(next.responses[status]), at + "." + status, false);
      }
    }
  }
  for (const [name, old] of Object.entries(before.components.schemas))
    compare(old, after.components.schemas[name], name, false);
  parameters(
    Object.values(before.components.parameters),
    Object.values(after.components.parameters),
    "parameters",
  );
  return changes;
}

if (import.meta.url === pathToFileURL(process.argv[1]!).href) {
  const file = "docs/api/openapi.json";
  const cwd = new URL("../../../", import.meta.url);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  if (git("ls-tree", "--name-only", "origin/main", "--", file).trim()) {
    const changes = incompatible(
      JSON.parse(git("show", "origin/main:" + file)) as Document,
      JSON.parse(readFileSync(new URL(file, cwd), "utf8")) as Document,
    );
    if (changes.length) {
      console.error(changes.join("\n"));
      process.exitCode = 1;
    }
  }
}
