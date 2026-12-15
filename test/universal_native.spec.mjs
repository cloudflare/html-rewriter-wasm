import { readFileSync } from "node:fs";
import test from "ava";

// Each test file runs in a process of its own, so this global is only here
class NativeHTMLRewriter {}
globalThis.HTMLRewriter = NativeHTMLRewriter;

test("is the HTMLRewriter that a runtime has built in", async (t) => {
  const { HTMLRewriter } = await import("html-rewriter-wasm/universal");
  t.is(HTMLRewriter, NativeHTMLRewriter);
});

test("the polyfill keeps the HTMLRewriter that a runtime has built in", async (t) => {
  await import("html-rewriter-wasm/polyfill");
  t.is(globalThis.HTMLRewriter, NativeHTMLRewriter);
});

test("has entry points without WebAssembly for runtimes with one built in", async (t) => {
  const { exports } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8")
  );
  for (const [entry, file] of [
    ["./universal", "native.js"],
    ["./polyfill", "polyfill.native.js"],
  ]) {
    const conditions = Object.keys(exports[entry]);
    for (const runtime of ["workerd", "bun"]) {
      t.is(exports[entry][runtime], `./dist/universal/${file}`);
      // Conditions are matched in order, and these runtimes match `node` too
      t.true(conditions.indexOf(runtime) < conditions.indexOf("node"));
    }
    const source = readFileSync(
      new URL(`../dist/universal/${file}`, import.meta.url),
      "utf8"
    );
    t.false(source.includes("import"));
  }
  const native = await import("../dist/universal/native.js");
  t.is(native.HTMLRewriter, NativeHTMLRewriter);
  t.deepEqual(
    Object.keys(await import("../dist/universal/polyfill.native.js")),
    []
  );
});
