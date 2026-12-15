import { readFileSync } from "node:fs";
import { initSync } from "./html_rewriter.js";
import { createHTMLRewriter } from "./rewriter.js";

let loaded = false;

const WasmHTMLRewriter = createHTMLRewriter({
  // Compiles the WebAssembly module when the first rewriter is created
  initSync() {
    if (loaded) return;
    const bytes = readFileSync(
      new URL("../html_rewriter_bg.wasm", import.meta.url)
    );
    initSync({ module: new WebAssembly.Module(bytes) });
    loaded = true;
  },
});

// A runtime that has `HTMLRewriter` built in keeps its own
export const HTMLRewriter = globalThis.HTMLRewriter ?? WasmHTMLRewriter;
