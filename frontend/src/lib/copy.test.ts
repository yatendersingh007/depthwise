import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Owner rule: no em dash or en dash in anything a user can read, and a missing value is "--".
 * This reads every source file of the app (not tests) with the TypeScript parser and looks at the
 * text a user could see: string literals, template literal parts and JSX text. Comments are not
 * visited, so they are free to use any characters.
 */

const SRC = path.resolve(__dirname, "..");
const DASHES = /[—–]/;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules") sourceFiles(p, out);
    } else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

export interface Hit {
  file: string;
  line: number;
  text: string;
}

/** Every dash found in the user-visible text of one source file. */
export function dashesIn(file: string, code: string): Hit[] {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const hits: Hit[] = [];
  const check = (node: ts.Node, text: string) => {
    if (DASHES.test(text)) hits.push({ file: path.relative(SRC, file), line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: text.trim().slice(0, 90) });
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) check(node, node.text);
    else if (ts.isJsxText(node)) check(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

describe("the scanner", () => {
  it("sees string literals, template parts and JSX text, and ignores comments", () => {
    const code = [
      "// a comment — with an em dash",
      "/* and – an en dash */",
      'export const a = "Depthbeam — charts";',
      "export const b = `range ${1}–${2} done`;",
      "export const c = <p>from – to {/* a — comment */}</p>;",
      'export const d = "plain -- text";',
      'export const e = "\\u2014";',
    ].join("\n");
    const hits = dashesIn("x.tsx", code);
    expect(hits.map((h) => h.line)).toEqual([3, 4, 5, 7]);
  });
});

describe("user-visible text", () => {
  it("has no em or en dash anywhere in the app (missing values are written --)", () => {
    const hits = sourceFiles(SRC).flatMap((f) => dashesIn(f, fs.readFileSync(f, "utf8")));
    expect(hits.map((h) => `${h.file}:${h.line}  ${h.text}`)).toEqual([]);
  });

  it("has none in what the server sends: API errors, emails and notifications", () => {
    const hits = sourceFiles(path.resolve(SRC, "../../backend/src")).flatMap((f) => dashesIn(f, fs.readFileSync(f, "utf8")));
    expect(hits.map((h) => `${h.file}:${h.line}  ${h.text}`)).toEqual([]);
  });

  it("has none in the page title, the description and the install manifest", () => {
    for (const f of ["app/layout.tsx", "app/manifest.ts", "app/opengraph-image.alt.txt", "app/twitter-image.alt.txt", "../public/brand/share-image-source.html"]) {
      const text = fs.readFileSync(path.join(SRC, f), "utf8");
      const code = f.endsWith(".tsx") || f.endsWith(".ts") ? dashesIn(f, text).map((h) => h.text) : DASHES.test(text) ? [f] : [];
      expect(code, f).toEqual([]);
    }
  });
});
