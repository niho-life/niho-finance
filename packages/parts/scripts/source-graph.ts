import { existsSync, readdirSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import ts from "typescript";

/**
 * The source files a set of entries needs, with their imports rewritten so that they stand without
 * the workspace: an import from a package's index becomes an import from the files that declare the
 * names, and every relative import names its file (`./x.js`), as Node and every `moduleResolution`
 * take it.
 */
export interface SourceGraph {
  /** Path relative to `packages/` → the content to write. */
  files: Map<string, string>;
  /** npm packages the files import. */
  externals: Set<string>;
}

interface NamedImport {
  name: string;
  local: string;
  typeOnly: boolean;
}

const packageOf = (specifier: string) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

export function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

export function collectSources(packagesDir: string, entries: readonly string[]): SourceGraph {
  const config = ts.parseJsonConfigFileContent(
    {
      extends: resolve(packagesDir, "../tsconfig.base.json"),
      compilerOptions: { types: ["node"] },
    },
    ts.sys,
    packagesDir,
  );
  const program = ts.createProgram([...entries], { ...config.options, noEmit: true });
  const checker = program.getTypeChecker();
  const files = new Map<string, string>();
  const externals = new Set<string>();
  const inside = (path: string) => path.startsWith(packagesDir + sep);
  const indexes = new Set(
    readdirSync(packagesDir)
      .map((name) => resolve(packagesDir, name, "src/index.ts"))
      .filter(existsSync),
  );
  const queue = entries.map((entry) => resolve(entry));

  const specifierTo = (from: string, to: string) => {
    const path = relative(dirname(from), to).split(sep).join("/");
    const named = path.startsWith(".") ? path : `./${path}`;
    return named.replace(/\.ts$/, ".js");
  };
  /** The file that declares an imported name, past every re-export. */
  const declarationOf = (name: ts.Identifier | ts.StringLiteral) => {
    let symbol = checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const file = symbol?.declarations?.[0]?.getSourceFile().fileName;
    if (!symbol || !file || !inside(file))
      throw new Error(
        `${name.getSourceFile().fileName}: cannot find where ${name.text} is declared`,
      );
    return { file, name: symbol.name };
  };

  while (queue.length) {
    const path = queue.pop()!;
    const key = relative(packagesDir, path).split(sep).join("/");
    if (files.has(key)) continue;
    if (path.endsWith(".json")) {
      files.set(key, ts.sys.readFile(path)!);
      continue;
    }
    const source = program.getSourceFile(path);
    if (!source) throw new Error(`${path} is not in the program`);
    const edits: { start: number; end: number; text: string }[] = [];
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          if (clause?.name)
            throw new Error(`${key}: default と名前つきの混在は扱えません (import)`);
          if (!bindings.elements.length)
            throw new Error(`${key}: 空の名前つき import は扱えません`);
        }
        if (indexes.has(path) && !clause)
          throw new Error(`${key}: 入口の副作用 import は扱えません`);
      }
      const specifier = statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier)) continue;
      const target = ts.resolveModuleName(specifier.text, path, config.options, ts.sys)
        .resolvedModule?.resolvedFileName;
      const real = target && ts.sys.realpath ? ts.sys.realpath(target) : target;
      if (!real || !inside(real)) {
        if (!specifier.text.startsWith("node:")) externals.add(packageOf(specifier.text));
        continue;
      }
      const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
      const bindings = ts.isImportDeclaration(statement)
        ? statement.importClause?.namedBindings
        : statement.exportClause;
      const names =
        bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
          ? bindings.elements
          : null;
      if (
        indexes.has(real) &&
        program
          .getSourceFile(real)
          ?.statements.some((item) => ts.isImportDeclaration(item) && !item.importClause)
      )
        throw new Error(`${real}: 入口の副作用 import は扱えません`);
      if (!indexes.has(real) || !names) {
        queue.push(real);
        edits.push({
          start: specifier.getStart(source),
          end: specifier.end,
          text: JSON.stringify(specifierTo(path, real)),
        });
        continue;
      }
      const byFile = new Map<string, NamedImport[]>();
      for (const element of names) {
        const declared = declarationOf(element.name);
        const list = byFile.get(declared.file) ?? [];
        list.push({
          name: declared.name,
          local: element.name.text,
          typeOnly: element.isTypeOnly || clause?.isTypeOnly === true,
        });
        byFile.set(declared.file, list);
      }
      const keyword = ts.isImportDeclaration(statement) ? "import" : "export";
      edits.push({
        start: statement.getStart(source),
        end: statement.end,
        text: [...byFile]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([file, list]) => {
            queue.push(file);
            const allTypes = list.every((row) => row.typeOnly);
            const items = list.map(
              (row) =>
                (row.typeOnly && !allTypes ? "type " : "") +
                (row.name === row.local ? row.name : `${row.name} as ${row.local}`),
            );
            return `${keyword} ${allTypes ? "type " : ""}{ ${items.join(", ")} } from ${JSON.stringify(specifierTo(path, file))};`;
          })
          .join("\n"),
      });
    }
    let content = source.text;
    for (const edit of edits.sort((a, b) => b.start - a.start))
      content = content.slice(0, edit.start) + edit.text + content.slice(edit.end);
    files.set(key, content);
  }
  return { files, externals };
}
