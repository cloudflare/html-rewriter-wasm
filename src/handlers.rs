use super::comment::Comment;
use super::doctype::Doctype;
use super::document_end::DocumentEnd;
use super::element::Element;
use super::text_chunk::TextChunk;
use super::*;
use js_sys::{Function as JsFunction, Promise as JsPromise};
use lol_html::{
    html_content, DocumentContentHandlers as NativeDocumentContentHandlers,
    ElementContentHandlers as NativeElementContentHandlers,
};
use std::mem;
use std::rc::Rc;
use thiserror::Error;
use wasm_bindgen::JsCast;

// NOTE: Display is noop, because we'll unwrap JSValue error when it will be propagated to
// `write()` or `end()`.
#[derive(Error, Debug)]
#[error("JS handler error")]
pub struct HandlerJsErrorWrap(pub JsValue);
// Probably horribly unsafe, but it works™
unsafe impl Send for HandlerJsErrorWrap {}
unsafe impl Sync for HandlerJsErrorWrap {}

#[wasm_bindgen(raw_module = "./asyncify.js")]
extern "C" {
    #[wasm_bindgen(js_name = awaitPromise)]
    fn suspend_until_settled(stack_ptr: *mut u8, promise: &JsPromise);

    #[wasm_bindgen(js_name = takeSettled, catch)]
    fn take_settled(stack_ptr: *mut u8) -> JsResult<JsValue>;
}

/// Suspends the rewriter until `promise` settles. Returns the value it was
/// fulfilled with, or the reason it was rejected with as the error.
pub(crate) fn await_promise(stack_ptr: *mut u8, promise: &JsPromise) -> JsResult<JsValue> {
    // Unwinds the stack. We get back here when the promise has settled and the
    // stack has been rewound.
    suspend_until_settled(stack_ptr, promise);
    take_settled(stack_ptr)
}

macro_rules! make_handler {
    ($handler:ident, $JsArgType:ident, $this:ident, $stack_ptr:ident, $arg_ty:ty) => {
        move |arg: &mut $arg_ty| {
            let (js_arg, anchor) = $JsArgType::from_native(arg, $stack_ptr);
            let js_arg = JsValue::from(js_arg);

            let res = $handler
                .call1(&$this, &js_arg)
                .and_then(|res| match res.dyn_ref::<JsPromise>() {
                    Some(promise) => await_promise($stack_ptr, promise).map(|_| ()),
                    None => Ok(()),
                })
                .map_err(|e| HandlerJsErrorWrap(e).into());

            mem::drop(anchor);

            res
        }
    };
}
pub(crate) use make_handler;

pub trait IntoNativeHandlers<T> {
    fn into_native(self, stack_ptr: *mut u8) -> T;
}

#[wasm_bindgen]
extern "C" {
    pub type ElementContentHandlers;

    #[wasm_bindgen(method, getter)]
    fn element(this: &ElementContentHandlers) -> Option<JsFunction>;

    #[wasm_bindgen(method, getter)]
    fn comments(this: &ElementContentHandlers) -> Option<JsFunction>;

    #[wasm_bindgen(method, getter)]
    fn text(this: &ElementContentHandlers) -> Option<JsFunction>;
}

impl IntoNativeHandlers<NativeElementContentHandlers<'static>> for ElementContentHandlers {
    fn into_native(self, stack_ptr: *mut u8) -> NativeElementContentHandlers<'static> {
        let handlers: Rc<JsValue> = Rc::new((&self).into());
        let mut native = NativeElementContentHandlers::default();

        if let Some(handler) = self.element() {
            let this = Rc::clone(&handlers);
            native = native.element(make_handler!(
                handler,
                Element,
                this,
                stack_ptr,
                html_content::Element
            ));
        }

        if let Some(handler) = self.comments() {
            let this = Rc::clone(&handlers);
            native = native.comments(make_handler!(
                handler,
                Comment,
                this,
                stack_ptr,
                html_content::Comment
            ));
        }

        if let Some(handler) = self.text() {
            let this = Rc::clone(&handlers);
            native = native.text(make_handler!(
                handler,
                TextChunk,
                this,
                stack_ptr,
                html_content::TextChunk
            ));
        }

        native
    }
}

#[wasm_bindgen]
extern "C" {
    pub type DocumentContentHandlers;

    #[wasm_bindgen(method, getter)]
    fn doctype(this: &DocumentContentHandlers) -> Option<JsFunction>;

    #[wasm_bindgen(method, getter)]
    fn comments(this: &DocumentContentHandlers) -> Option<JsFunction>;

    #[wasm_bindgen(method, getter)]
    fn text(this: &DocumentContentHandlers) -> Option<JsFunction>;

    #[wasm_bindgen(method, getter)]
    fn end(this: &DocumentContentHandlers) -> Option<JsFunction>;
}

impl IntoNativeHandlers<NativeDocumentContentHandlers<'static>> for DocumentContentHandlers {
    fn into_native(self, stack_ptr: *mut u8) -> NativeDocumentContentHandlers<'static> {
        let handlers: Rc<JsValue> = Rc::new((&self).into());
        let mut native = NativeDocumentContentHandlers::default();

        if let Some(handler) = self.doctype() {
            let this = Rc::clone(&handlers);
            native = native.doctype(make_handler!(
                handler,
                Doctype,
                this,
                stack_ptr,
                html_content::Doctype
            ));
        }

        if let Some(handler) = self.comments() {
            let this = Rc::clone(&handlers);
            native = native.comments(make_handler!(
                handler,
                Comment,
                this,
                stack_ptr,
                html_content::Comment
            ));
        }

        if let Some(handler) = self.text() {
            let this = Rc::clone(&handlers);
            native = native.text(make_handler!(
                handler,
                TextChunk,
                this,
                stack_ptr,
                html_content::TextChunk
            ));
        }

        if let Some(handler) = self.end() {
            let this = Rc::clone(&handlers);
            native = native.end(make_handler!(
                handler,
                DocumentEnd,
                this,
                stack_ptr,
                html_content::DocumentEnd
            ));
        }

        native
    }
}
