/*
 * JellyFish card — shipped with the JellyFish Local integration.
 *
 *   type: custom:jellyfish-card
 *   entity: light.jellyfish            # required
 *   entities:                          # optional: zone picker (e.g. all + each output)
 *     - light.jellyfish_all_zones
 *     - light.jellyfish_front
 *   name: Roofline                     # optional
 *   folders: [Colors, Halloween]       # optional: only show these folders
 *   exclude_folders: [Home Assistant]  # optional: hide these folders
 *   save_folder: Custom                # optional (where "Save as a look" stores)
 *   delete_folders: [Custom]           # optional: limit hold-to-delete to these folders
 *                                      #   (stock patterns can never be deleted)
 *   palette_folder: Colors             # optional: folder whose solid colors fill the palette
 */
const VERSION = "0.6.3";

// Used only when the controller's Colors folder isn't available.
const PALETTE = [
  ["#ffbe6e", "Warm White"], ["#ffffff", "White"], ["#ff0000", "Red"], ["#ff3200", "Red Orange"],
  ["#ff6400", "Orange"], ["#ffc828", "Yellow"], ["#00ff00", "Green"], ["#3cff96", "Mint Green"],
  ["#00e6d2", "Turquoise"], ["#50b4ff", "Sky Blue"], ["#0000ff", "Blue"], ["#8c00ff", "Purple"],
  ["#ff00ff", "Hot Pink"], ["#ff5aaa", "Pink"],
];
const OFF = "#000000";
const hsl = (hex) => {
  const [r, g, b] = hexToRgbRaw(hex).map((x) => x / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const sat = d / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, sat, l];
};
// "1 on 3 off" style looks: each lit color followed by the same number of
// unlit bulbs. Returns [litColors, gap], or null when the list isn't like that.
function splitGap(colors) {
  if (!colors.length || !lit(colors[0])) return null;
  const litOnes = [];
  let gap = -1;
  let i = 0;
  while (i < colors.length) {
    if (!lit(colors[i])) return null;
    litOnes.push(colors[i]);
    let n = 0;
    i++;
    while (i < colors.length && !lit(colors[i])) { n++; i++; }
    if (gap === -1) gap = n;
    else if (n !== gap) return null;
  }
  return gap > 0 ? [litOnes, gap] : null;
}

function withGap(colors, gap) {
  if (!gap) return colors.slice();
  const out = [];
  for (const c of colors) {
    out.push(c);
    for (let i = 0; i < gap; i++) out.push(OFF);
  }
  return out;
}

function hexToRgbRaw(h) {
  const v = h.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16));
}
const TYPE_HELP = {
  Color: "Holds still",
  Chase: "Runs along the roof",
  Paint: "Paints color over color",
  Stacker: "Stacks up from one end",
  Sequence: "Steps through the colors",
  "Multi-Paint": "Paints in blocks",
};
const MAX_SWATCH = 10;

// Values from entity state go into innerHTML, so only trust known shapes.
// A pattern type is used only when it is one of ours; a color only when it is
// a plain #rrggbb.
const knownType = (t) => (typeof t === "string" && Object.hasOwn(TYPE_HELP, t) ? t : "");
const HEX = /^#[0-9a-f]{6}$/i;
const hexList = (list) => (Array.isArray(list) ? list.filter((c) => typeof c === "string" && HEX.test(c)) : []);
const FAV = "__favorites__";

const hexToRgb = (h) => {
  const v = h.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16));
};
const rgbToHex = (r, g, b) =>
  "#" + [r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(Number(x)) || 0)).toString(16).padStart(2, "0")).join("");
const triples = (flat) => {
  const out = [];
  for (let i = 0; i + 2 < (flat || []).length; i += 3) out.push(rgbToHex(flat[i], flat[i + 1], flat[i + 2]));
  return out;
};
const lit = (hex) => {
  const [r, g, b] = hexToRgb(hex);
  return Math.max(r, g, b) > 24;
};
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

class JellyFishCard extends HTMLElement {
  static getStubConfig(hass) {
    const e = Object.keys(hass.states).find(
      (id) => id.startsWith("light.") && hass.states[id].attributes.zones !== undefined
    );
    return { entity: e || "light.jellyfish" };
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error("Set 'entity' to a JellyFish light");
    this._config = { save_folder: "Home Assistant", ...config };
    this._entities = config.entities && config.entities.length ? config.entities : [config.entity];
    this._active = this._active && this._entities.includes(this._active) ? this._active : config.entity;
    this._tab = this._tab || "looks";
    this._draft = null;
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" });
      this.shadowRoot.addEventListener("click", (e) => this._onClick(e));
      this.shadowRoot.addEventListener("input", (e) => this._onInput(e));
      this.shadowRoot.addEventListener("change", (e) => this._onChange(e));
      this.shadowRoot.addEventListener("keydown", (e) => this._onKey(e));
      // Hold a saved look to delete it (right-click does the same on desktop).
      this.shadowRoot.addEventListener("pointerdown", (e) => this._holdStart(e));
      for (const ev of ["pointerup", "pointercancel"]) {
        this.shadowRoot.addEventListener(ev, () => this._holdCancel());
      }
      this.shadowRoot.addEventListener("pointermove", (e) => this._holdMove(e));
      this.shadowRoot.addEventListener("contextmenu", (e) => {
        const t = e.target.closest("[data-hold]");
        if (!t) return;
        e.preventDefault();
        this._askDelete(t.dataset.hold);
      });
    }
    this._render();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    const st = this._state;
    const sig = st
      ? `${st.state}|${st.attributes.effect}|${st.attributes.brightness}|${st.attributes.colors}|${JSON.stringify(st.attributes.breathing || null)}`
      : "none";
    if (first || sig !== this._sig) {
      this._sig = sig;
      if (!this._dragging) this._render();
    }
    if (first || !this._catalog) this._loadCatalog();
  }

  getCardSize() {
    return 8;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6, rows: "auto" };
  }

  get _state() {
    return this._hass && this._hass.states[this._active];
  }

  async _loadCatalog(force = false) {
    if (!this._hass || (this._loading && !force)) return;
    this._loading = true;
    try {
      this._catalog = await this._hass.callWS({ type: "jellyfish_local/catalog", entity_id: this._active });
      this._favorites = new Set(this._catalog.favorites || []);
      if (!this._folder) {
        const names = this._folders().map((f) => f.name);
        this._folder = this._favorites.size ? FAV : names.includes("Accent") ? "Accent" : names[0];
      }
      this._error = null;
    } catch (err) {
      this._error = "Couldn't load patterns from the controller. They'll show up when it's reachable.";
    }
    this._loading = false;
    this._render();
  }

  _folders() {
    const all = (this._catalog && this._catalog.folders) || [];
    const only = this._config.folders;
    const exclude = this._config.exclude_folders || [];
    return all.filter(
      (f) => !f.name.startsWith("_") && (!only || only.includes(f.name)) && !exclude.includes(f.name),
    );
  }

  _call(domain, service, data = {}) {
    return this._hass.callService(domain, service, { entity_id: this._active, ...data }).catch((err) => {
      this._toast(err && err.message ? err.message : "That didn't work");
    });
  }

  _toast(message) {
    this.dispatchEvent(new CustomEvent("hass-notification", { detail: { message }, bubbles: true, composed: true }));
  }

  _ensureDraft() {
    if (this._draft) return;
    const a = (this._state && this._state.attributes) || {};
    // Keep "off" spacers (they're part of looks like 1-on-3-off), but start
    // from warm white if nothing is actually lit.
    let playing = hexList(a.colors).slice(0, this._maxColors());
    // Gaps are unlit bulbs in the color list (that's how the stock "1 On 3 Off"
    // looks do it), so turn an even pattern of them back into the gap setting.
    let gap = 0;
    const split = splitGap(playing);
    if (split) [playing, gap] = split;
    const colors = playing.some(lit) ? playing : [];
    this._draft = {
      colors: colors.length ? colors : ["#ffbe6e"],
      type: knownType(a.pattern_type) || "Color",
      speed: a.speed || 50,
      direction: ["Left", "Center", "Right"].includes(a.direction) ? a.direction : "Center",
      gap,
      saving: false,
      name: "",
      editing: null,
    };
  }

  // ------------------------------------------------------------------ events
  _onClick(e) {
    if (this._suppressClick) {
      // The release after a long-press shouldn't also play the look (or hit the
      // Delete button that just appeared under the finger). Some devices send no
      // click after a long-press, so the flag also expires on its own.
      this._suppressClick = false;
      if (Date.now() < (this._suppressUntil || 0)) return;
    }
    const t = e.target.closest("[data-act]");
    if (!t) return;
    const act = t.dataset.act;
    const v = t.dataset.v;
    const d = this._draft;
    switch (act) {
      case "breathe": {
        const st = this._state;
        const a = (st && st.attributes) || {};
        if (a.breathing) {
          this._call("jellyfish_local", "stop_breathe");
        } else {
          // Breathe down from where it is now to 40% of that, about a 9 s breath.
          const high = a.brightness ? Math.max(5, Math.round((a.brightness * 100) / 255)) : 50;
          this._call("jellyfish_local", "breathe", { high, low: Math.max(2, Math.round(high * 0.4)), period: 9 });
        }
        break;
      }
      case "power":
        this._call("light", "toggle");
        break;
      case "zone":
        this._active = v;
        this._draft = null;
        this._render();
        this._loadCatalog(true);
        break;
      case "tab":
        this._tab = v;
        if (v === "create") this._ensureDraft();
        this._render();
        break;
      case "folder":
        this._folder = v;
        this._render();
        break;
      case "look":
        this._call("light", "turn_on", { effect: v });
        break;
      case "fav":
        this._toggleFav(v);
        break;
      case "del-yes":
        this._deletePattern(v);
        break;
      case "del-no":
        this._confirmDelete = null;
        this._render();
        break;
      case "slot":
        this._draft.editing = Number(v);
        this._render();
        this.shadowRoot.querySelector(`#pick-${v}`)?.click();
        break;
      case "remove":
        if (d.colors.length > 1) d.colors.splice(Number(v), 1);
        this._render();
        break;
      case "add":
        if (this._fits(d.colors.length + 1, d.gap)) d.colors.push(v || "#ffffff");
        else this._toast("No room for another color with this gap");
        this._render();
        break;
      case "type":
        d.type = v;
        this._render();
        break;
      case "dir":
        d.direction = v;
        this._render();
        break;
      case "spacing": {
        const next = Math.max(0, d.gap + Number(v));
        if (this._fits(d.colors.length, next)) d.gap = next;
        else this._toast("That's the biggest gap that fits these colors");
        this._render();
        break;
      }
      case "any":
        if (this._fits(d.colors.length + 1, d.gap)) {
          d.colors.push("#ffffff");
          d.editing = d.colors.length - 1;
          this._render();
          this.shadowRoot.querySelector(`#pick-${d.editing}`)?.click();
        }
        break;
      case "from-current":
        this._draft = null;
        this._ensureDraft();
        this._render();
        break;
      case "try":
        this._run();
        break;
      case "save-start":
        d.saving = true;
        this._render();
        this.shadowRoot.querySelector("#save-name")?.focus();
        break;
      case "save-cancel":
        d.saving = false;
        this._render();
        break;
      case "save":
        this._save();
        break;
      default:
        break;
    }
  }

  _onInput(e) {
    const t = e.target;
    if (t.id === "bright") {
      this._dragging = true;
      this.shadowRoot.querySelector("#bright-val").textContent = `${t.value}%`;
    } else if (t.id === "live-speed") {
      this._dragging = true;
      this.shadowRoot.querySelector("#live-speed-val").textContent = this._speedWord(Number(t.value));
    } else if (t.id === "speed") {
      this._draft.speed = Number(t.value);
      this.shadowRoot.querySelector("#speed-val").textContent = this._speedWord(this._draft.speed);
    } else if (t.id === "save-name") {
      this._draft.name = t.value;
    } else if (t.dataset.pick !== undefined) {
      this._draft.colors[Number(t.dataset.pick)] = t.value;
      const dot = this.shadowRoot.querySelector(`[data-act="slot"][data-v="${t.dataset.pick}"]`);
      if (dot) dot.style.setProperty("--c", t.value);
    }
  }

  _onChange(e) {
    const t = e.target;
    if (t.id === "bright") {
      this._dragging = false;
      this._call("light", "turn_on", { brightness_pct: Number(t.value) });
    } else if (t.id === "live-speed") {
      this._dragging = false;
      this._call("jellyfish_local", "adjust_pattern", { speed: Number(t.value) });
    } else if (t.dataset.pick !== undefined) {
      this._render();
    }
  }

  _onKey(e) {
    if (e.target.id === "save-name" && e.key === "Enter") this._save();
    if (e.target.id === "save-name" && e.key === "Escape") {
      this._draft.saving = false;
      this._render();
    }
  }

  _payload() {
    const d = this._draft;
    const data = { colors: withGap(d.colors, d.gap).map(hexToRgb), pattern_type: d.type, direction: d.direction };
    if (d.type !== "Color") data.speed = d.speed;
    return data;
  }

  async _run() {
    await this._call("jellyfish_local", "run_pattern", this._payload());
  }

  async _save() {
    const d = this._draft;
    const name = (d.name || "").trim();
    if (!name) {
      this._toast("Give the look a name first");
      return;
    }
    if (name.includes("/")) {
      this._toast("Names can't contain /");
      return;
    }
    try {
      await this._hass.callService("jellyfish_local", "run_pattern", { entity_id: this._active, ...this._payload() });
      await this._hass.callService("jellyfish_local", "save_pattern", {
        entity_id: this._active,
        name,
        folder: this._config.save_folder,
      });
      this._toast(`Saved "${name}"`);
      d.saving = false;
      d.name = "";
      this._folder = this._config.save_folder;
      this._tab = "looks";
      await this._loadCatalog(true);
    } catch (err) {
      this._toast(err && err.message ? err.message : "Couldn't save the look");
    }
  }

  _speedWord(v) {
    if (v <= 15) return "Slow";
    if (v <= 40) return "Relaxed";
    if (v <= 70) return "Lively";
    return "Fast";
  }

  // ------------------------------------------------------------------ render
  _string(colors, { count = 18, cls = "", motion = "" } = {}) {
    // Off (black) colors are spacers in a pattern: draw them as unlit bulbs.
    const safe = hexList(colors);
    const use = safe.length ? safe : ["#000000"];
    let dots = "";
    for (let i = 0; i < count; i++) {
      const c = use[i % use.length];
      dots += lit(c) ? `<i style="--c:${c};--i:${i}"></i>` : `<i class="unlit" style="--i:${i}"></i>`;
    }
    return `<span class="string ${esc(cls)}" data-motion="${esc(motion)}">${dots}</span>`;
  }

  _render() {
    if (!this.shadowRoot || !this._config) return;
    const hass = this._hass;
    const st = this._state;
    if (!hass) return;
    // Replacing innerHTML wholesale makes mobile browsers clamp the page scroll
    // back to the top. Pin the host height across the swap AND remember every
    // scroll container we sit inside, then put the scroll back — so tapping a
    // tab, folder or control never jumps the page.
    const prevH = this.offsetHeight;
    if (prevH) this.style.minHeight = `${prevH}px`;
    if (this._releaseH) cancelAnimationFrame(this._releaseH);
    this._releaseH = requestAnimationFrame(() => {
      this._releaseH = 0;
      this.style.minHeight = "";
    });
    const scrollers = this._scrollAncestors();
    const tops = scrollers.map((s) => s.scrollTop);
    const restoreScroll = () => {
      scrollers.forEach((s, i) => {
        if (s.scrollTop !== tops[i]) s.scrollTop = tops[i];
      });
    };
    if (!st) {
      this.shadowRoot.innerHTML = `<style>${CSS}</style><ha-card><div class="empty">${esc(this._active)} isn't available. Check the JellyFish Local integration.</div></ha-card>`;
      restoreScroll();
      requestAnimationFrame(restoreScroll);
      return;
    }
    const a = st.attributes;
    const on = st.state === "on";
    const unavailable = st.state === "unavailable";
    const pct = a.brightness ? Math.max(1, Math.round((a.brightness * 100) / 255)) : 0;
    const effect = a.effect && a.effect !== "off" ? a.effect : null;
    const colors = hexList(a.colors).length
      ? hexList(a.colors)
      : Array.isArray(a.rgb_color)
        ? [rgbToHex(...a.rgb_color.map(Number))]
        : [];
    const look = effect ? effect.split("/").pop() : colors.length ? "Solid color" : "";
    const breathing = on && a.breathing ? a.breathing : null;
    const status = unavailable
      ? "Controller offline"
      : !on
        ? "Off"
        : breathing
          ? `${look}${look ? ", " : ""}breathing ${Number(breathing.low)}–${Number(breathing.high)}%`
          : `${look}${look ? ", " : ""}${pct}%`;
    const type = knownType(a.pattern_type);
    const motion = on && type && type !== "Color" ? type.toLowerCase() : "";
    // A speed slider on the main card, shown only when an animated look is
    // playing (hidden for solid colors, which have no speed).
    const animated = on && !unavailable && effect && type && type !== "Color";
    const spd = Number.isFinite(a.speed) ? a.speed : 50;
    const name = this._config.name || a.friendly_name || "JellyFish";

    const zones =
      this._entities.length > 1
        ? `<div class="zones" role="tablist">${this._entities
            .map((id) => {
              const s = hass.states[id];
              const label = s ? (s.attributes.friendly_name || id).replace(/^JellyFish\s*/i, "") || "All" : id;
              return `<button role="tab" aria-selected="${id === this._active}" class="chip ${id === this._active ? "sel" : ""}" data-act="zone" data-v="${esc(id)}">${esc(label)}</button>`;
            })
            .join("")}</div>`
        : "";

    const body = this._tab === "create" ? this._createView() : this._looksView(effect);

    this.shadowRoot.innerHTML = `<style>${CSS}</style>
      <ha-card class="${on ? "on" : "off"}">
        <div class="roof" aria-hidden="true">${this._string(colors, { count: 26, cls: on ? "glow" : "dim", motion })}</div>
        <div class="head">
          <div class="title">
            <div class="name">${esc(name)}</div>
            <div class="status">${esc(status)}</div>
          </div>
          <button class="power ${on ? "is-on" : ""}" data-act="power" aria-pressed="${on}" aria-label="${on ? "Turn off" : "Turn on"}" ${unavailable ? "disabled" : ""}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
        </div>
        ${zones}
        <label class="bright">
          <ha-icon icon="mdi:brightness-6"></ha-icon>
          <input id="bright" type="range" min="1" max="100" value="${pct || 100}" aria-label="Brightness" ${unavailable ? "disabled" : ""}>
          <span id="bright-val">${pct || 100}%</span>
        </label>
        ${
          animated
            ? `<label class="bright">
          <ha-icon icon="mdi:speedometer"></ha-icon>
          <input id="live-speed" type="range" min="1" max="100" value="${spd}" aria-label="Speed">
          <span id="live-speed-val">${this._speedWord(spd)}</span>
        </label>`
            : ""
        }
        ${
          on && !unavailable
            ? `<div class="effects">
          <button class="chip ${breathing ? "sel" : ""}" data-act="breathe" aria-pressed="${!!breathing}">
            <ha-icon icon="mdi:weather-windy"></ha-icon>${breathing ? "Stop breathing" : "Breathe"}
          </button>
        </div>`
            : ""
        }
        <div class="tabs" role="tablist">
          <button role="tab" aria-selected="${this._tab === "looks"}" class="${this._tab === "looks" ? "sel" : ""}" data-act="tab" data-v="looks">Looks</button>
          <button role="tab" aria-selected="${this._tab === "create"}" class="${this._tab === "create" ? "sel" : ""}" data-act="tab" data-v="create">Make your own</button>
        </div>
        ${body}
      </ha-card>`;
    const row = this.shadowRoot.querySelector(".folders");
    if (row && this._folderScroll) row.scrollLeft = this._folderScroll;
    row?.addEventListener("scroll", () => (this._folderScroll = row.scrollLeft), { passive: true });
    restoreScroll();
    requestAnimationFrame(restoreScroll);
  }

  _scrollAncestors() {
    // Every element we're nested inside, across shadow boundaries, plus the
    // document scroller. Restoring scrollTop on a non-scrolling one is a no-op,
    // so recording them all is safe and finds whichever one actually scrolls.
    const list = [];
    let node = this;
    while (node) {
      let parent = node.parentNode || node.host;
      if (parent instanceof ShadowRoot) parent = parent.host;
      if (!parent || parent.nodeType !== 1) break;
      list.push(parent);
      node = parent;
    }
    const se = document.scrollingElement;
    if (se && !list.includes(se)) list.push(se);
    return list;
  }

  _allPatterns() {
    const map = {};
    for (const f of (this._catalog && this._catalog.folders) || []) {
      for (const p of f.patterns) map[p.key] = p;
    }
    return map;
  }

  _canDelete(p) {
    // The integration decides: only looks people saved, never stock patterns.
    if (!p || !(p.deletable ?? false)) return false;
    // Deleting changes the controller itself, so Home Assistant only lets admins do it.
    if (!(this._hass && this._hass.user && this._hass.user.is_admin)) return false;
    const only = this._config.delete_folders;
    return !only || only.includes(p.key.slice(0, p.key.lastIndexOf("/")));
  }

  _holdStart(e) {
    // A new press: any click swallowed after the last long-press is done with.
    this._suppressClick = false;
    const t = e.target.closest("[data-hold]");
    if (!t || (e.pointerType === "mouse" && e.button !== 0)) return;
    this._holdCancel();
    this._holdXY = [e.clientX, e.clientY];
    this._holdTimer = setTimeout(() => {
      this._holdTimer = null;
      this._suppressClick = true;
      this._suppressUntil = Date.now() + 700;
      if (navigator.vibrate) navigator.vibrate(15);
      this._askDelete(t.dataset.hold);
    }, 550);
  }

  _holdMove(e) {
    if (!this._holdTimer || !this._holdXY) return;
    // Scrolling the list isn't a hold.
    if (Math.hypot(e.clientX - this._holdXY[0], e.clientY - this._holdXY[1]) > 10) this._holdCancel();
  }

  _holdCancel() {
    if (this._holdTimer) clearTimeout(this._holdTimer);
    this._holdTimer = null;
  }

  _askDelete(key) {
    this._confirmDelete = key;
    this._render();
  }

  async _deletePattern(key) {
    const name = key.slice(key.lastIndexOf("/") + 1).trim();
    this._confirmDelete = null;
    try {
      const res = await this._hass.callWS({
        type: "jellyfish_local/delete_pattern",
        entity_id: this._active,
        pattern: key,
      });
      this._favorites = new Set(res.favorites || []);
      this._toast(`Deleted "${name}"`);
    } catch (err) {
      this._toast(err && err.message ? err.message : `Couldn't delete "${name}"`);
    }
    await this._loadCatalog(true);
  }

  async _toggleFav(key) {
    this._favorites = this._favorites || new Set();
    if (this._favorites.has(key)) this._favorites.delete(key);
    else this._favorites.add(key);
    this._render();
    try {
      const res = await this._hass.callWS({
        type: "jellyfish_local/set_favorites",
        entity_id: this._active,
        favorites: [...this._favorites],
      });
      this._favorites = new Set(res.favorites);
      if (this._catalog) this._catalog.favorites = res.favorites;
    } catch (err) {
      this._toast("Couldn't save favorites");
    }
    this._render();
  }

  _looksView(effect) {
    if (this._error && !this._catalog) return `<div class="empty">${esc(this._error)}</div>`;
    if (!this._catalog) return `<div class="empty">Loading looks…</div>`;
    const folders = this._folders();
    if (!folders.length) return `<div class="empty">No saved patterns on the controller yet. Make one in “Make your own”.</div>`;
    const favs = this._favorites || new Set();
    const showingFavs = this._folder === FAV;
    const all = this._allPatterns();
    let patterns;
    if (showingFavs) {
      patterns = [...favs].map((k) => all[k]).filter(Boolean);
    } else {
      const current = folders.find((f) => f.name === this._folder) || folders[0];
      this._folder = current.name;
      patterns = current.patterns;
    }
    const favChip = favs.size
      ? `<button class="chip ${showingFavs ? "sel" : ""}" data-act="folder" data-v="${FAV}" title="Favorites">&#9733;</button>`
      : "";
    const chips =
      favChip +
      folders
        .map(
          (f) =>
            `<button class="chip ${f.name === this._folder && !showingFavs ? "sel" : ""}" data-act="folder" data-v="${esc(f.name)}">${esc(f.name)}</button>`
        )
        .join("");
    const tiles = patterns
      .map((p) => {
        const sel = p.key === effect;
        const isFav = favs.has(p.key);
        const name = esc(p.name.trim());
        if (this._confirmDelete === p.key) {
          return `<div class="look confirm" role="alertdialog" aria-label="Delete ${name}?">
            <span class="confirm-q">Delete &ldquo;${name}&rdquo;?</span>
            <span class="confirm-btns">
              <button class="btn danger" data-act="del-yes" data-v="${esc(p.key)}">Delete</button>
              <button class="btn" data-act="del-no">Cancel</button>
            </span>
          </div>`;
        }
        const hold = this._canDelete(p) ? ` data-hold="${esc(p.key)}"` : "";
        return `<div class="look ${sel ? "sel" : ""}">
            <button class="look-play" data-act="look" data-v="${esc(p.key)}" aria-pressed="${sel}"${hold}>
              ${this._string(triples(p.colors), { count: MAX_SWATCH, cls: "mini" })}
              <span class="look-name">${name}</span>
            </button>
            <button class="fav ${isFav ? "on" : ""}" data-act="fav" data-v="${esc(p.key)}" aria-pressed="${isFav}" aria-label="${isFav ? "Remove favorite" : "Add favorite"}" title="${isFav ? "Remove favorite" : "Add favorite"}">${isFav ? "&#9733;" : "&#9734;"}</button>
          </div>`;
      })
      .join("");
    const holdHint =
      !showingFavs && patterns.some((p) => this._canDelete(p))
        ? `<p class="hint hold-hint">Press and hold a look to delete it.</p>`
        : "";
    const hint = showingFavs && !patterns.length
      ? `<div class="empty">No favorites yet. Tap the &#9734; on any look to add it here.</div>`
      : `<div class="grid">${tiles}</div>${holdHint}`;
    return `<div class="folders">${chips}</div>${hint}`;
  }

  _maxColors() {
    return (this._catalog && this._catalog.max_colors) || 30;
  }

  // The controller takes 30 colors, and every gap bulb counts as one.
  _fits(count, gap) {
    return count * (1 + gap) <= this._maxColors();
  }

  _palette() {
    // The controller's own named solid colors (the app's Colors folder), so the
    // card offers the same shades as the JellyFish app. Whites first, then by hue.
    const seen = new Set();
    const out = [];
    const folder = this._config.palette_folder || "Colors";
    for (const f of (this._catalog && this._catalog.folders) || []) {
      if (f.name !== folder) continue;
      for (const p of f.patterns) {
        const c = triples(p.colors);
        if (c.length !== 1 || !lit(c[0]) || seen.has(c[0])) continue;
        seen.add(c[0]);
        out.push([c[0], p.name.trim()]);
      }
    }
    const list = out.length ? out : PALETTE;
    // Whites (by name — a 2700K white is technically a saturated orange — or
    // by being nearly grey) come first, warm to cool; then colors by hue.
    const isWhite = ([c, n]) => /white|warm|cool/i.test(n) || hsl(c)[1] < 0.2;
    const coolness = (c) => {
      const [r, , b] = hexToRgbRaw(c);
      return b - r;
    };
    return [...list].sort((x, y) => {
      const w1 = isWhite(x), w2 = isWhite(y);
      if (w1 !== w2) return w1 ? -1 : 1;
      if (w1) return coolness(x[0]) - coolness(y[0]);
      const [h1, , l1] = hsl(x[0]);
      const [h2, , l2] = hsl(y[0]);
      return Math.round(h1 / 12) - Math.round(h2 / 12) || l2 - l1;
    });
  }

  _createView() {
    this._ensureDraft();
    const d = this._draft;
    const slots = d.colors
      .map(
        (c, i) => `<span class="slot-wrap">
          <button class="slot ${lit(c) ? "" : "off"}" style="--c:${c}" data-act="slot" data-v="${i}" aria-label="Color ${i + 1}${lit(c) ? "" : " (off)"}, change"></button>
          <input class="picker" id="pick-${i}" type="color" value="${c}" data-pick="${i}" tabindex="-1" aria-hidden="true">
          ${d.colors.length > 1 ? `<button class="x" data-act="remove" data-v="${i}" aria-label="Remove color ${i + 1}">×</button>` : ""}
        </span>`
      )
      .join("");
    const max = this._maxColors();
    const add =
      this._fits(d.colors.length + 1, d.gap)
        ? `<div class="palette" aria-label="Add a color">${this._palette()
            .map(
              ([c, n]) =>
                `<button class="swatch" style="--c:${c}" data-act="add" data-v="${c}" aria-label="Add ${esc(n)}" title="${esc(n)}"></button>`
            )
            .join("")}
            <button class="swatch off" style="--c:${OFF}" data-act="add" data-v="${OFF}" aria-label="Add a gap (off)" title="Off (gap)"></button>
            <button class="swatch any" data-act="any" aria-label="Any color" title="Any color…"></button>
          </div>`
        : d.gap
          ? `<p class="hint">No room for more colors with this gap — the controller takes ${max} bulbs per look, unlit ones included. Make the gap smaller to add more.</p>`
          : `<p class="hint">That's the most colors the controller can use in one look (${max}).</p>`;
    const types = Object.keys(TYPE_HELP)
      .map(
        (t) =>
          `<button class="chip ${d.type === t ? "sel" : ""}" data-act="type" data-v="${t}">${t === "Color" ? "Solid" : t}</button>`
      )
      .join("");
    const moving = d.type !== "Color";
    const dirs = ["Left", "Center", "Right"]
      .map(
        (v) =>
          `<button class="chip ${d.direction === v ? "sel" : ""}" data-act="dir" data-v="${v}">${{ Left: "← Left", Center: "Out from center", Right: "Right →" }[v]}</button>`
      )
      .join("");
    const save = d.saving
      ? `<div class="save-row">
          <input id="save-name" type="text" maxlength="60" placeholder="Name this look" value="${esc(d.name)}" aria-label="Name for this look">
          <button class="btn primary" data-act="save">Save</button>
          <button class="btn" data-act="save-cancel">Cancel</button>
        </div>`
      : `<div class="actions">
          <button class="btn primary" data-act="try">Show it on the house</button>
          <button class="btn" data-act="save-start">Save as a look…</button>
        </div>`;
    return `<div class="create">
        <div class="preview">${this._string(withGap(d.colors, d.gap), { count: 24, cls: "glow", motion: moving ? d.type.toLowerCase() : "" })}</div>
        <div class="row-head"><span>Colors <span class="sub">${withGap(d.colors, d.gap).length} of ${max}</span></span><button class="link" data-act="from-current">Start from what's on</button></div>
        <div class="slots">${slots}</div>
        ${add}
        <div class="row-head"><span>Movement</span><span class="sub">${esc(TYPE_HELP[d.type])}</span></div>
        <div class="chips">${types}</div>
        ${
          moving
            ? `<label class="speed"><span>Speed</span><input id="speed" type="range" min="1" max="100" value="${d.speed}" aria-label="Speed"><span id="speed-val">${this._speedWord(d.speed)}</span></label>
               <div class="chips">${dirs}</div>`
            : ""
        }
        <div class="spacing"><span>Unlit bulbs between colors</span>
          <span class="stepper"><button data-act="spacing" data-v="-1" aria-label="Less gap">−</button><b>${d.gap}</b><button data-act="spacing" data-v="1" aria-label="More gap">+</button></span>
        </div>
        ${save}
      </div>`;
  }
}

const CSS = `
:host { --jf-gap: 12px; --jf-radius: 14px; }
ha-card { padding: 0 0 16px; overflow: hidden; }
button { font: inherit; color: inherit; cursor: pointer; }
button:focus-visible, input:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
.empty { padding: 20px 16px; color: var(--secondary-text-color); }

/* The roofline: one row of bulbs in the colors that are on */
.roof { padding: 18px 16px 10px; overflow: hidden; }
.string { display: flex; justify-content: space-between; gap: 3px; min-width: 0; overflow: hidden; }
.string i { display: block; width: 8px; height: auto; aspect-ratio: 1; border-radius: 50%; background: var(--c); flex: 0 1 auto; min-width: 4px; }
.string i.unlit { background: color-mix(in srgb, var(--primary-text-color) 14%, transparent); box-shadow: none !important; animation: none !important; }
.roof .string i { width: 9px; }
.string.glow i { box-shadow: 0 0 6px 1px var(--c), 0 0 14px 2px color-mix(in srgb, var(--c) 45%, transparent); }
.string.dim i { opacity: .22; box-shadow: none; }
.string.mini { gap: 2px; justify-content: flex-start; }
.string.mini i { width: 7px; flex-shrink: 0; }

@media (prefers-reduced-motion: no-preference) {
  .string[data-motion="chase"] i, .string[data-motion="sequence"] i, .string[data-motion="multi-paint"] i {
    animation: jf-run 1.6s linear infinite; animation-delay: calc(var(--i) * -0.09s);
  }
  .string[data-motion="paint"] i, .string[data-motion="stacker"] i {
    animation: jf-fill 2.4s ease-in-out infinite; animation-delay: calc(var(--i) * 0.06s);
  }
}
@keyframes jf-run { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: .35; transform: scale(.8); } }
@keyframes jf-fill { 0% { opacity: .2; } 40%,100% { opacity: 1; } }

.head { display: flex; align-items: center; gap: var(--jf-gap); padding: 4px 16px 8px; }
.title { flex: 1; min-width: 0; }
.name { font-size: 1.25rem; font-weight: 500; line-height: 1.3; }
.status { color: var(--secondary-text-color); font-size: .9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.power { width: 48px; height: 48px; border-radius: 50%; border: 1px solid var(--divider-color); background: transparent; display: grid; place-items: center; }
.power.is-on { background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: transparent; }
.power:disabled { opacity: .4; cursor: default; }

.zones { display: flex; gap: 8px; padding: 0 16px 8px; flex-wrap: wrap; }
.bright { display: flex; align-items: center; gap: 10px; padding: 4px 16px 12px; color: var(--secondary-text-color); }
.bright input, .speed input { flex: 1; accent-color: var(--primary-color); min-height: 28px; }
.effects { display: flex; gap: 8px; padding: 0 16px 12px; }
.effects .chip { display: inline-flex; align-items: center; gap: 6px; }
.effects ha-icon { --mdc-icon-size: 18px; }
#bright-val { width: 3.2em; text-align: right; font-variant-numeric: tabular-nums; color: var(--primary-text-color); }
#live-speed-val { width: 4.5em; text-align: right; color: var(--secondary-text-color); }

.tabs { display: flex; margin: 0 16px 12px; border-bottom: 1px solid var(--divider-color); }
.tabs button { flex: 1; background: none; border: 0; padding: 10px 0; color: var(--secondary-text-color); border-bottom: 2px solid transparent; margin-bottom: -1px; }
.tabs button.sel { color: var(--primary-text-color); border-bottom-color: var(--primary-color); font-weight: 500; }

.chip { border: 1px solid var(--divider-color); background: transparent; border-radius: 999px; padding: 6px 12px; white-space: nowrap; font-size: .9rem; }
.chip.sel { background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: transparent; }
.folders { display: flex; gap: 8px; overflow-x: auto; padding: 0 16px 12px; scrollbar-width: none; }
.folders::-webkit-scrollbar { display: none; }

.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; padding: 0 16px; }
.look { position: relative; border-radius: var(--jf-radius); border: 1px solid var(--divider-color); min-height: 64px; }
.look.sel { border-color: var(--primary-color); box-shadow: inset 0 0 0 1px var(--primary-color); }
.look-play { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; text-align: left; padding: 12px 40px 12px 12px; background: transparent; border: 0; width: 100%; border-radius: var(--jf-radius); }
.look-name { font-size: .92rem; line-height: 1.25; }
.fav { position: absolute; top: 6px; right: 6px; width: 30px; height: 30px; border: 0; border-radius: 50%; background: transparent; color: var(--secondary-text-color); font-size: 1.1rem; line-height: 1; padding: 0; }
.fav.on { color: #f5c518; }
.look-play[data-hold] { -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; }
.look.confirm { display: flex; flex-direction: column; justify-content: center; gap: 8px; padding: 10px 12px; border-color: var(--error-color, #db4437); }
.confirm-q { font-size: .92rem; line-height: 1.25; }
.confirm-btns { display: flex; gap: 6px; flex-wrap: wrap; }
.confirm-btns .btn { padding: 6px 12px; }
.btn.danger { background: var(--error-color, #db4437); color: #fff; border-color: transparent; }
.hold-hint { padding: 8px 16px 0; }
.folders { -webkit-mask-image: linear-gradient(90deg, #000 94%, transparent); mask-image: linear-gradient(90deg, #000 94%, transparent); }

.create { padding: 0 16px; display: flex; flex-direction: column; gap: 12px; }
.preview { padding: 14px 12px; border-radius: var(--jf-radius); background: color-mix(in srgb, var(--primary-text-color) 6%, transparent); }
.row-head { display: flex; align-items: baseline; justify-content: space-between; font-weight: 500; }
.row-head .sub { font-weight: 400; color: var(--secondary-text-color); font-size: .9rem; }
.link { background: none; border: 0; color: var(--primary-color); padding: 0; font-size: .9rem; }
.slots { display: flex; gap: 14px; flex-wrap: wrap; }
.slot-wrap { position: relative; }
.slot { width: 44px; height: 44px; border-radius: 50%; background: var(--c); border: 2px solid var(--card-background-color); box-shadow: 0 0 0 1px var(--divider-color), 0 0 12px color-mix(in srgb, var(--c) 60%, transparent); }
.picker { position: absolute; inset: 0; opacity: 0; pointer-events: none; width: 44px; height: 44px; }
.x { position: absolute; top: -6px; right: -6px; width: 22px; height: 22px; border-radius: 50%; border: 0; background: var(--secondary-background-color, #444); line-height: 1; padding: 0; }
.palette { display: flex; gap: 8px; flex-wrap: wrap; }
.slot.off, .swatch.off { background: linear-gradient(135deg, transparent 46%, var(--secondary-text-color, #888) 46%, var(--secondary-text-color, #888) 54%, transparent 54%); box-shadow: none; border: 2px dashed var(--secondary-text-color, #888); }
.swatch.any { background: conic-gradient(red, yellow, lime, cyan, blue, magenta, red); border: 1px solid var(--divider-color); }
.swatch { width: 28px; height: 28px; border-radius: 50%; background: var(--c); border: 1px solid var(--divider-color); padding: 0; }
.chips { display: flex; gap: 8px; flex-wrap: wrap; }
.speed { display: flex; align-items: center; gap: 10px; }
#speed-val { width: 4.5em; text-align: right; color: var(--secondary-text-color); }
.spacing { display: flex; align-items: center; justify-content: space-between; }
.stepper { display: inline-flex; align-items: center; gap: 12px; }
.stepper button { width: 36px; height: 36px; border-radius: 50%; border: 1px solid var(--divider-color); background: transparent; font-size: 1.1rem; }
.stepper b { min-width: 2ch; text-align: center; font-variant-numeric: tabular-nums; }
.actions, .save-row { display: flex; gap: 8px; flex-wrap: wrap; }
.save-row input { flex: 1; min-width: 140px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--divider-color); background: transparent; color: inherit; font: inherit; }
.btn { padding: 10px 16px; border-radius: 999px; border: 1px solid var(--divider-color); background: transparent; }
.btn.primary { background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: transparent; }
.hint { margin: 0; color: var(--secondary-text-color); font-size: .9rem; }
`;

if (!customElements.get("jellyfish-card")) {
  customElements.define("jellyfish-card", JellyFishCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "jellyfish-card",
    name: "JellyFish",
    description: "Pick a look or make your own for JellyFish lights.",
    preview: false,
  });
  console.info(`%c JELLYFISH-CARD %c ${VERSION} `, "background:#7b2ff7;color:#fff", "");
}
