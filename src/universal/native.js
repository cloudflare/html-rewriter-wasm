// Cloudflare Workers and Bun have `HTMLRewriter` built in, so no WebAssembly is
// loaded, or bundled, for them
export const HTMLRewriter = globalThis.HTMLRewriter;
