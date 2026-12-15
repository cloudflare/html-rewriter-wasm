import type { DocumentHandlers, ElementHandlers } from "../html_rewriter.js";

export type {
  Comment,
  Content,
  ContentStream,
  ContentTypeOptions,
  Doctype,
  DocumentEnd,
  DocumentHandlers,
  Element,
  ElementHandlers,
  EndTag,
  TextChunk,
} from "../html_rewriter.js";

/**
 * `HTMLRewriter` as it is built into Cloudflare Workers: the built-in class
 * where the runtime has one, and one backed by WebAssembly elsewhere.
 * Importing this module has no side effects. To define the global where it is
 * missing, import `html-rewriter-wasm/polyfill`.
 *
 * @see https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/
 */
export class HTMLRewriter {
  constructor();
  on(selector: string, handlers: ElementHandlers): this;
  onDocument(handlers: DocumentHandlers): this;
  transform(response: Response): Response;
}
