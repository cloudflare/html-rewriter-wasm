import init from "./html_rewriter.js";
import { createHTMLRewriter } from "./rewriter.js";

const WasmHTMLRewriter = createHTMLRewriter({
  // Fetches the WebAssembly module when the first rewriter is created.
  // Bundlers recognize this `new URL()` and emit the module as an asset.
  init: () =>
    init({
      module_or_path: new URL("../html_rewriter_bg.wasm", import.meta.url),
    }),
});

// A runtime that has `HTMLRewriter` built in keeps its own
export const HTMLRewriter = globalThis.HTMLRewriter ?? WasmHTMLRewriter;
