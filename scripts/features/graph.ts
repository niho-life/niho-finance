import { realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "../..");
const registries = ["packages/db/src/features/index.ts", "apps/web/features/index.ts"];

export interface ClosureOptions {
  features: readonly string[];
  root?: string;
}

/** Each file points to the first importer on a shortest path from an entry. */
export function closure(entries: readonly string[], options: ClosureOptions) {
  const base = realpathSync(options.root ?? root);
  const web = join(base, "apps/web");
  const config = ts.readConfigFile(join(web, "tsconfig.json"), (file) => ts.sys.readFile(file));
  if (config.error)
    throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const { options: compilerOptions } = ts.parseJsonConfigFileContent(config.config, ts.sys, web);
  const queue = entries.map((file) => resolve(base, file));
  const program = ts.createProgram(queue, { ...compilerOptions, noEmit: true });
  const checker = program.getTypeChecker();
  const parents = new Map<string, string | null>(queue.map((file) => [file, null]));

  for (const file of queue) {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`Missing source: ${file}`);
    const add = (path: string) => {
      if (!path.startsWith(base + "/") || /\/(node_modules|generated)\//.test(path)) return;
      if (parents.has(path)) return;
      parents.set(path, file);
      queue.push(path);
    };
    if (registries.includes(relative(base, file))) {
      for (const feature of options.features) {
        const module = ts.resolveModuleName(
          "./" + feature,
          file,
          compilerOptions,
          ts.sys,
        ).resolvedModule;
        if (!module) throw new Error(`Missing feature ${feature} in ${dirname(file)}`);
        add(module.resolvedFileName);
      }
      continue;
    }

    function follow(specifier: string, names?: readonly ts.ModuleExportName[]) {
      const module = ts.resolveModuleName(specifier, file, compilerOptions, ts.sys).resolvedModule;
      if (!module) return;
      const path = realpathSync(module.resolvedFileName);
      if (names && /^packages\/[^/]+\/src\/index\.ts$/.test(relative(base, path))) {
        for (const name of names) {
          const alias = checker.getSymbolAtLocation(name);
          const symbol =
            alias && alias.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(alias) : alias;
          const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
          add(declaration?.getSourceFile().fileName ?? path);
        }
      } else add(path);
    }
    visitImports(source, follow, { base });
  }
  return parents;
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
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (!all && clause?.isTypeOnly) return;
      const bindings = clause?.namedBindings;
      if (!all && bindings && ts.isNamedImports(bindings) && !clause?.name) {
        const names = bindings.elements.filter((item) => !item.isTypeOnly).map((item) => item.name);
        if (names.length) follow(node.moduleSpecifier.text, names);
      } else follow(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      if (!all && node.isTypeOnly) return;
      const bindings = node.exportClause;
      if (!all && bindings && ts.isNamedExports(bindings)) {
        const names = bindings.elements.filter((item) => !item.isTypeOnly).map((item) => item.name);
        if (names.length) follow(node.moduleSpecifier.text, names);
      } else follow(node.moduleSpecifier.text);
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
