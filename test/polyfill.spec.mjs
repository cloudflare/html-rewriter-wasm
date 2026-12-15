import test from "ava";

// Each test file runs in a process of its own
test("defines the global where there is none, and exports nothing", async (t) => {
  t.is(globalThis.HTMLRewriter, undefined);
  const polyfill = await import("html-rewriter-wasm/polyfill");
  t.deepEqual(Object.keys(polyfill), []);
  const { HTMLRewriter } = await import("html-rewriter-wasm/universal");
  t.is(globalThis.HTMLRewriter, HTMLRewriter);
  const res = new globalThis.HTMLRewriter()
    .on("p", { element: (element) => void element.setInnerContent("ok") })
    .transform(new Response("<p></p>"));
  t.is(await res.text(), "<p>ok</p>");
});
