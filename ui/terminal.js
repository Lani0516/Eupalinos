import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { call, toast } from "./common.js";
function theme() {
  const css = getComputedStyle(document.documentElement);
  return {
    background: css.getPropertyValue("--base").trim(),
    foreground: css.getPropertyValue("--text").trim(),
    cursor: css.getPropertyValue("--text").trim(),
  };
}
export function createTerminalView() {
  let view = null;
  function detach() {
    if (!view) return;
    view.resize.disconnect();
    view.x.dispose();
    view = null;
  }
  function recolor() {
    if (view) view.x.options.theme = theme();
  }
  async function paint(id) {
    const s = view;
    if (!s || s.id !== id) return;
    if (s.busy) {
      s.again = true;
      return;
    }
    s.busy = true;
    try {
      do {
        s.again = false;
        const r = await call("term_read", { id, offset: s.offset });
        if (view !== s) break;
        if (r.lost) s.x.write("\r\n[Earlier terminal output expired]\r\n");
        if (r.data) {
          const b = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
          await new Promise((resolve) => s.x.write(b, resolve));
        }
        s.offset = r.end;
        if (r.exit !== null && !s.finished) {
          s.finished = true;
          s.x.write(`\r\n[Process exited with code ${r.exit}]\r\n`);
        }
      } while (s.again && view === s);
    } catch (error) {
      if (view === s) toast(error);
    } finally {
      s.busy = false;
    }
  }
  function mount(id, el, focus = true) {
    if (view?.id === id) {
      if (el !== view.el && el?.isConnected) {
        view.el.id = el.id;
        el.replaceWith(view.el);
      }
      if (focus) view.x.focus();
      return;
    }
    detach();
    if (!el?.isConnected) return;
    const x = new Terminal({
      fontFamily: "Menlo, monospace",
      fontSize: 13,
      scrollback: 1500,
      allowProposedApi: false,
      theme: theme(),
      convertEol: false,
    });
    const fit = new FitAddon();
    x.loadAddon(fit);
    x.open(el);
    let last = "",
      pending = false;
    const resize = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight || pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        if (view?.x !== x) return;
        fit.fit();
        const value = x.cols + "x" + x.rows;
        if (value !== last) {
          last = value;
          call("term_resize", { id, cols: x.cols, rows: x.rows }).catch((e) => {
            if (view?.x === x) toast(e);
          });
        }
      });
    });
    resize.observe(el);
    view = {
      id,
      x,
      el,
      resize,
      offset: 0,
      busy: false,
      again: false,
      finished: false,
    };
    let inputs = Promise.resolve();
    x.onData((text) => {
      inputs = inputs
        .then(() => {
          if (view?.x === x) return call("term_input", { id, text });
        })
        .catch((e) => {
          if (view?.x === x) toast(e);
        });
    });
    void paint(id);
    if (focus) x.focus();
  }
  return { detach, recolor, paint, mount };
}
export const { detach, recolor, paint, mount } = createTerminalView();
