export interface ContentTypeOptions {
  html?: boolean;
}

/**
 * A `ReadableStream` of UTF-8 encoded text in `Uint8Array` chunks. Declared
 * structurally, so that these types don't depend on a particular set of global
 * types.
 */
export interface ContentStream {
  getReader(): {
    read(): Promise<{ done: boolean; value?: ArrayBufferView }>;
    cancel(reason?: any): Promise<void>;
  };
}

/**
 * Content to insert: a string, or a `ReadableStream` or the body of a
 * `Response`, which are written to the output as they arrive.
 */
export type Content =
  | string
  | ContentStream
  | { readonly body: ContentStream | null };

export class Element {
  before(content: Content, options?: ContentTypeOptions): this;
  after(content: Content, options?: ContentTypeOptions): this;
  replace(content: Content, options?: ContentTypeOptions): this;
  remove(): this;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): this;
  removeAttribute(name: string): this;
  prepend(content: Content, options?: ContentTypeOptions): this;
  append(content: Content, options?: ContentTypeOptions): this;
  setInnerContent(content: Content, options?: ContentTypeOptions): this;
  removeAndKeepContent(): this;
  readonly attributes: IterableIterator<[string, string]>;
  readonly namespaceURI: string;
  readonly removed: boolean;
  tagName: string;
  onEndTag(handler: (this: this, endTag: EndTag) => void | Promise<void>): void;
}

export class EndTag {
  before(content: Content, options?: ContentTypeOptions): this;
  after(content: Content, options?: ContentTypeOptions): this;
  remove(): this;
  name: string;
}

export class Comment {
  before(content: Content, options?: ContentTypeOptions): this;
  after(content: Content, options?: ContentTypeOptions): this;
  replace(content: Content, options?: ContentTypeOptions): this;
  remove(): this;
  readonly removed: boolean;
  text: string;
}

export class TextChunk {
  before(content: Content, options?: ContentTypeOptions): this;
  after(content: Content, options?: ContentTypeOptions): this;
  replace(content: Content, options?: ContentTypeOptions): this;
  remove(): this;
  readonly lastInTextNode: boolean;
  readonly removed: boolean;
  readonly text: string;
}

export class Doctype {
  readonly name: string | null;
  readonly publicId: string | null;
  readonly systemId: string | null;
}

export class DocumentEnd {
  append(content: string, options?: ContentTypeOptions): this;
}

export interface ElementHandlers {
  element?(element: Element): void | Promise<void>;
  comments?(comment: Comment): void | Promise<void>;
  text?(text: TextChunk): void | Promise<void>;
}

export interface DocumentHandlers {
  doctype?(doctype: Doctype): void | Promise<void>;
  comments?(comment: Comment): void | Promise<void>;
  text?(text: TextChunk): void | Promise<void>;
  end?(end: DocumentEnd): void | Promise<void>;
}

export interface HTMLRewriterOptions {
  enableEsiTags?: boolean;
}

export class HTMLRewriter {
  /**
   * @param outputSink Receives the output. It can return a promise to hold up
   * content that is being inserted from a stream: the rewriter waits for that
   * promise before it reads the next chunk of the stream, and fails if the
   * promise is rejected. Other output isn't held up.
   */
  constructor(
    outputSink: (chunk: Uint8Array) => void,
    options?: HTMLRewriterOptions
  );
  on(selector: string, handlers: ElementHandlers): this;
  onDocument(handlers: DocumentHandlers): this;
  write(chunk: Uint8Array): Promise<void>;
  end(): Promise<void>;
  free(): void;
}
