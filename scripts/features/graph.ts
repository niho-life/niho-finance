import { realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "../..");
export const registries = [
  "packages/api/src/features/index.ts",
  "packages/db/src/features/index.ts",
  "apps/web/features/index.ts",
];

export interface ClosureOptions {
  features: readonly string[];
  root?: string;
  all?: boolean;
}

/** Each file points to the first importer on a shortest path from an entry. */
export function closure(entries: readonly string[], options: ClosureOptions) {
  return walker(entries, options)(entries);
}

export function walker(entries: readonly string[], options: ClosureOptions) {
  const base = realpathSync(options.root ?? root);
  const web = join(base, "apps/web");
  const config = ts.readConfigFile(join(web, "tsconfig.json"), (file) => ts.sys.readFile(file));
  if (config.error)
    throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const { options: compilerOptions } = ts.parseJsonConfigFileContent(config.config, ts.sys, web);
  const cache = ts.createModuleResolutionCache(base, (path) => path, compilerOptions);
  const program = ts.createProgram(
    entries.map((file) => resolve(base, file)),
    {
      ...compilerOptions,
      allowJs: options.all,
      noEmit: true,
    },
  );
  const checker = program.getTypeChecker();
  return (roots: readonly string[], available?: Set<string>) => {
    const queue = roots.map((file) => resolve(base, file));
    const parents = new Map<string, string | null>(queue.map((file) => [file, null]));

    for (const file of queue) {
      if (file.endsWith(".css")) continue;
      if (available && available.has(file)) continue;
      const source = program.getSourceFile(file);
      if (!source) throw new Error(`Missing source: ${file}`);
      const add = (path: string, entrance = false) => {
        if (
          path.startsWith(web + "/own/") ||
          !path.startsWith(base + "/") ||
          /\/(node_modules|generated|\.own)\//.test(path)
        )
          return;
        if (parents.has(path)) return;
        if (available && !available.has(path) && !path.includes("/test/")) {
          parents.set(path, file);
          return;
        }
        parents.set(path, file);
        if (!entrance) queue.push(path);
      };
      if (registries.includes(relative(base, file))) {
        for (const feature of options.features) {
          const module = ts.resolveModuleName(
            "./" + feature,
            file,
            compilerOptions,
            ts.sys,
          ).resolvedModule;
          if (!module && feature === "journal-export" && file === resolve(base, registries[0]!))
            continue;
          // The customers API follows in phase 3.
          if (
            !module &&
            (feature === "customers" || feature === "deal-profit" || feature === "hours") &&
            file === resolve(base, registries[0]!)
          )
            continue;
          if (!module) throw new Error(`Missing feature ${feature} in ${dirname(file)}`);
          add(module.resolvedFileName);
        }
        continue;
      }

      function follow(specifier: string, names?: readonly ts.ModuleExportName[]) {
        const module = ts.resolveModuleName(
          specifier,
          file,
          compilerOptions,
          ts.sys,
          cache,
        ).resolvedModule;
        if (!module) {
          if (options.all && specifier.endsWith(".css")) add(resolve(dirname(file), specifier));
          return;
        }
        const path = realpathSync(module.resolvedFileName);
        if (names && /^packages\/[^/]+\/src\/index\.ts$/.test(relative(base, path))) {
          if (options.all) {
            const index = program.getSourceFile(path)!;
            add(path, index.statements.every(ts.isExportDeclaration));
          }
          for (const name of names) {
            const alias = checker.getSymbolAtLocation(name);
            const symbol =
              alias && alias.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(alias) : alias;
            const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
            const target = declaration?.getSourceFile().fileName ?? path;
            if (options.all && target.startsWith(dirname(path) + "/")) {
              for (let dir = dirname(target); dir !== dirname(path); dir = dirname(dir)) {
                const nested = join(dir, "index.ts");
                if (program.getSourceFile(nested)) add(nested);
              }
            }
            add(target);
          }
        } else add(path);
      }
      visitImports(source, follow, { base, all: options.all });
    }
    return parents;
  };
}

export function visitImports(
  source: ts.SourceFile,
  follow: (specifier: string, names?: readonly ts.ModuleExportName[]) => void,
  { base = root, all = false } = {},
) {
  const file = source.fileName;
  function followExpression(specifier: ts.Expression | undefined) {
    if (specifier && ts.isStringLiteralLike(specifier)) follow(specifier.text);
    else throw new Error(`Cannot follow a computed import in ${relative(base, file)}`);
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier)) return;
      const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
      if (!all && (clause?.isTypeOnly || (ts.isExportDeclaration(node) && node.isTypeOnly))) return;
      const bindings = ts.isExportDeclaration(node) ? node.exportClause : clause?.namedBindings;
      if (
        bindings &&
        (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
        !clause?.name
      ) {
        const names = bindings.elements
          .filter((item) => all || !item.isTypeOnly)
          .map((item) => item.name);
        if (names.length) follow(specifier.text, names);
      } else follow(specifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      if (all || !node.isTypeOnly) followExpression(node.moduleReference.expression);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (all && ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      followExpression(node.arguments[0]);
    } else if (all && ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      followExpression(node.argument.literal);
    ts.forEachChild(node, visit);
  }
  visit(source);
}

export function entrance(source: ts.SourceFile, files: Set<string>) {
  return (
    source.statements
      .filter((node) => {
        if (
          !ts.isExportDeclaration(node) ||
          !node.moduleSpecifier ||
          !ts.isStringLiteral(node.moduleSpecifier)
        )
          return true;
        if (!node.moduleSpecifier.text.startsWith(".")) return true;
        const target = resolve(dirname(source.fileName), node.moduleSpecifier.text);
        return [target, target + ".ts", target + ".tsx", join(target, "index.ts")].some((file) =>
          files.has(file),
        );
      })
      .map((node) => node.getFullText(source))
      .join("")
      .trim() + "\n"
  );
}
