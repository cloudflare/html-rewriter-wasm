import { HTMLRewriter } from "./browser.js";

// Defines the global where the runtime doesn't have `HTMLRewriter` built in
globalThis.HTMLRewriter ??= HTMLRewriter;
