import { contentSourceService } from "../services/content-source-service.mjs";
import { normalizePurposeSearch as normalizeSearch } from "../utils/roll-purposes.mjs";
import { evaluateTalentDraft, talentRewardTypes } from "../utils/talent-tree.mjs";
import { editorPrice, editorTypeName } from "./talent-editor.mjs";

const pageSize = 15;
const t = key => game.i18n.localize("GUM.Talents." + key);

export function directoryNode(scope, reward, sourceUuid, tierId, id) {
  const choices = scope === "equipment" && reward.type === "disadvantage";
  return { id, tierId, sourceUuid, reward, requires: [], level: null, ...(choices ? { budget: "quantity" } : {}) };
}

export class TalentDirectory {
  query = "";
  type = "";
  limit = pageSize;
  scroll = 0;
  prices = new Map();

  constructor(scope) {
    this.scope = scope;
    this.types = talentRewardTypes(scope);
  }

  invalidate() {
    this.index = null;
    this.prices.clear();
    this.sourceIds = this.loading = null;
    this.entries = [];
    this.invalidSources = [];
  }

  async loadSources() {
    const ids = contentSourceService.getSourceIds("talentTrees");
    if (this.sourceIds?.join("|") === ids.join("|")) return this.loading;
    this.invalidate();
    this.sourceIds = ids;
    if (!ids.length) return;
    this.loading = contentSourceService.getIndex("talentTrees", { fields: ["name", "img"] }).then(({ entries, invalidSources }) => {
      if (this.sourceIds !== ids) return;
      this.invalidSources = invalidSources.map(source => source.id);
      this.entries = entries.filter(entry => this.types.includes(entry.type) && game.packs.get(entry.sourcePackId)?.visible !== false);
      this.index = null;
      this.loading = null;
    });
    return this.loading;
  }

  async resolve(row) {
    if (!row.pack) return game.items.get(row.id);
    const pack = game.packs.get(row.pack);
    if (!pack || pack.visible === false || !this.sourceIds?.includes(row.pack)) return null;
    return pack.getDocument(row.id);
  }

  search(items) {
    if (!this.index) {
      this.index = [];
      for (const { id, name, type } of items.values()) {
        if (this.types.includes(type)) this.index.push({ id, type, key: normalizeSearch(name) });
      }
      const collator = new Intl.Collator(game.i18n.lang, { numeric: true });
      const priorities = new Map(this.sourceIds?.map((id, i) => [id, i + 1]));
      for (const entry of this.entries ?? []) {
        this.index.push({ id: entry._id ?? entry.id, name: entry.name, type: entry.type, img: entry.img,
          uuid: entry.uuid, pack: entry.sourcePackId, key: normalizeSearch(entry.name) });
      }
      this.index.sort((a, b) => (priorities.get(a.pack) ?? 0) - (priorities.get(b.pack) ?? 0) || collator.compare(a.key, b.key));
    }
    const terms = normalizeSearch(this.query).split(/\s+/);
    const matches = [];
    for (const row of this.index) {
      if (this.type && row.type !== this.type) continue;
      if (!terms.every(term => row.key.includes(term))) continue;
      if (matches.length === this.limit) return { matches, more: true };
      matches.push(row);
    }
    return { matches, more: false };
  }

  // Only materialize visible rewards. Reuse the purchase calculation with an empty ledger.
  price(item, mode) {
    const key = mode + ":" + (item.uuid ?? item.id);
    if (!this.prices.has(key)) {
      const { name, type, img, uuid, system } = item;
      const reward = { name, type, img, system: system.toObject?.() ?? system };
      const node = directoryNode(this.scope, reward, uuid, "base", item.id);
      const tree = { scope: this.scope, mode, tiers: [{ id: "base", threshold: 0 }], nodes: [node] };
      const status = evaluateTalentDraft(tree, {}, []).status.get(item.id);
      const negative = status.reason === "NegativeCost";
      this.prices.set(key, { price: negative ? t("NegativeCost") : editorPrice(status), negative });
    }
    return this.prices.get(key);
  }

  bind(panel, system, { add, preview, signal }) {
    const input = panel.querySelector("input");
    const results = panel.querySelector(".te-results");
    const list = panel.querySelector(".te-matches");
    const more = panel.querySelector(".te-more");
    const template = panel.querySelector("template");
    const filters = panel.querySelectorAll("[data-filter]");
    const used = new Set(system.nodes.map(node => node.sourceUuid));
    const status = panel.querySelector(".te-source-status");
    const sources = this.loadSources();
    let loading = Boolean(this.loading);
    const visible = new WeakMap();
    let timer, generation = 0;
    const draw = () => {
      const version = ++generation;
      const { matches, more: hasMore } = this.search(game.items);
      const rows = document.createDocumentFragment();
      clearTimeout(timer);
      const pending = [];
      for (const match of matches) {
        const { id, type, pack } = match;
        const entry = pack ? match : game.items.get(id);
        if (!entry) continue;
        const row = template.content.firstElementChild.cloneNode(true);
        const origin = pack ? game.packs.get(pack)?.title || pack : entry.folder?.name || t("WorldSource");
        const icon = document.createElement("i");
        icon.className = pack ? "fas fa-book" : "fas fa-folder";
        row.querySelector(".te-origin").append(icon, origin);
        row.querySelector("img").src = entry.img || "icons/svg/item-bag.svg";
        row.querySelector("strong").textContent = entry.name;
        row.querySelector(".te-used").hidden = !used.has(entry.uuid);
        row.title = [origin, entry.name, t("PreviewHint")].join("\n");
        const detail = row.querySelector("small");
        const show = item => {
          const { price, negative } = this.price(item, system.mode);
          row.disabled = negative;
          row.dataset.source = item.uuid;
          visible.set(row, item);
          detail.textContent = [editorTypeName(type), price].filter(Boolean).join(" · ");
        };
        if (!pack) show(entry);
        else {
          row.disabled = true;
          detail.textContent = editorTypeName(type) + " · …";
          pending.push(async () => {
            try {
              const item = await this.resolve(match);
              if (signal.aborted || !list.contains(row)) return;
              if (!item || item.type !== type) throw new Error("Missing source");
              show(item);
            } catch {
              detail.textContent = t("MissingSource");
            }
          });
        }
        rows.append(row);
      }
      // Wait for typing to pause, then fetch only the requested page with bounded concurrency.
      if (pending.length) timer = setTimeout(() => {
        const worker = async () => {
          while (!signal.aborted && pending.length && version === generation) await pending.shift()();
        };
        for (let i = 0; i < 4; i++) void worker();
      }, 150);
      list.replaceChildren(rows);
      more.hidden = !hasMore;
      status.hidden = !loading && !this.invalidSources?.length;
      status.textContent = loading ? t("LoadingSources") : [t("SourceUnavailable"), ...(this.invalidSources ?? [])].join(" · ");
      panel.querySelector(".te-no-match").hidden = loading || Boolean(list.childElementCount);
      for (const button of filters) button.setAttribute("aria-pressed", String(button.dataset.filter === this.type));
      results.scrollTop = this.scroll;
    };
    const reset = () => {
      this.limit = pageSize;
      this.scroll = 0;
      draw();
    };
    input.value = this.query;
    input.addEventListener("input", () => {
      this.query = input.value;
      reset();
    });
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") event.preventDefault();
    });
    for (const button of filters) button.addEventListener("click", () => {
      this.type = button.dataset.filter;
      reset();
    });
    more.addEventListener("click", () => {
      this.scroll = results.scrollTop;
      this.limit += pageSize;
      draw();
    });
    const choose = (event, action) => {
      const row = event.target.closest("[data-source]");
      if (!row) return;
      event.preventDefault();
      const item = visible.get(row);
      if (signal.aborted || !list.contains(row)) return;
      if (!item) return ui.notifications.warn(t("MissingSource"));
      this.scroll = results.scrollTop;
      action(item);
    };
    list.addEventListener("click", event => choose(event, add));
    list.addEventListener("contextmenu", event => choose(event, preview));
    draw();
    input.focus({ preventScroll: true });
    if (loading) sources.then(() => {
      if (signal.aborted || !this.sourceIds?.length) return;
      loading = false;
      draw();
    });
  }
}
