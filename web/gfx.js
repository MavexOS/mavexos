// MavexOS window compositor: shows the surfaces programs create with gfx_create as draggable windows over the terminal.
// The kernel host (wasi.js) calls globalThis.mavexGfx.{create,title,present,destroy}; input goes back through
// globalThis.mavexGfxEvent(id, type, a, b, c). Event types: 1 key down, 2 key up, 3 mouse move, 4 mouse down, 5 mouse up, 6 close, 7 wheel.
(() => {
  const desk = document.createElement("div");
  desk.id = "desk";
  document.body.appendChild(desk);
  const wins = {};
  let z = 10, cascade = 0;
  const ev = (id, t, a, b, c) => { if (globalThis.mavexGfxEvent) globalThis.mavexGfxEvent(id, t, a, b, c); };
  const mods = (e) => (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.metaKey ? 8 : 0);
  const raise = (w) => { w.el.style.zIndex = ++z; for (const o of Object.values(wins)) o.el.classList.toggle("focus", o === w); };

  globalThis.mavexGfx = {
    create(id, width, height, title) {
      const el = document.createElement("div");
      el.className = "mxwin";
      el.dataset.id = id;
      const bar = document.createElement("div");
      bar.className = "mxbar";
      const label = document.createElement("span");
      label.textContent = title;
      const close = document.createElement("button");
      close.textContent = "\u00d7";
      close.title = "close";
      bar.append(label, close);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.tabIndex = 0;
      el.append(bar, canvas);
      el.style.left = 40 + (cascade % 8) * 28 + "px";
      el.style.top = 40 + (cascade % 8) * 28 + "px";
      cascade++;
      desk.appendChild(el);
      const w = { el, canvas, label, ctx: canvas.getContext("2d") };
      wins[id] = w;
      raise(w);
      canvas.focus();

      const pos = (e) => { const r = canvas.getBoundingClientRect(); return [Math.floor((e.clientX - r.left) * (canvas.width / r.width)), Math.floor((e.clientY - r.top) * (canvas.height / r.height))]; };
      close.addEventListener("click", () => ev(id, 6, 0, 0, 0));
      el.addEventListener("mousedown", () => { raise(w); });
      bar.addEventListener("mousedown", (e) => {
        if (e.target === close) return;
        const ox = e.clientX - el.offsetLeft, oy = e.clientY - el.offsetTop;
        const move = (m) => { el.style.left = m.clientX - ox + "px"; el.style.top = m.clientY - oy + "px"; };
        const up = () => { removeEventListener("mousemove", move); removeEventListener("mouseup", up); };
        addEventListener("mousemove", move);
        addEventListener("mouseup", up);
        e.preventDefault();
      });
      canvas.addEventListener("mousemove", (e) => { const [x, y] = pos(e); ev(id, 3, x, y, e.buttons); });
      canvas.addEventListener("mousedown", (e) => { const [x, y] = pos(e); canvas.focus(); ev(id, 4, x, y, e.button); e.preventDefault(); });
      canvas.addEventListener("mouseup", (e) => { const [x, y] = pos(e); ev(id, 5, x, y, e.button); });
      canvas.addEventListener("wheel", (e) => { const [x, y] = pos(e); ev(id, 7, x, y, Math.round(e.deltaY) | 0); e.preventDefault(); }, { passive: false });
      canvas.addEventListener("contextmenu", (e) => e.preventDefault());
      canvas.addEventListener("keydown", (e) => { ev(id, 1, e.keyCode, e.key.length === 1 ? e.key.codePointAt(0) : 0, mods(e)); e.preventDefault(); e.stopPropagation(); });
      canvas.addEventListener("keyup", (e) => { ev(id, 2, e.keyCode, e.key.length === 1 ? e.key.codePointAt(0) : 0, mods(e)); e.preventDefault(); e.stopPropagation(); });
    },
    title(id, text) { const w = wins[id]; if (w) w.label.textContent = text; },
    present(id, rgba) {
      const w = wins[id];
      if (!w) return;
      w.ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), w.canvas.width, w.canvas.height), 0, 0);
    },
    destroy(id) {
      const w = wins[id];
      if (w) { w.el.remove(); delete wins[id]; }
    },
  };
})();
