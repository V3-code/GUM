import { normalizePurposeSearch } from "../utils/roll-purposes.mjs";
import { talentRewardLevel } from "../utils/talent-tree.mjs";

const t = key => game.i18n.localize("GUM.Talents." + key);
const escape = value => foundry.utils.escapeHTML(String(value ?? ""));
const icons = { sync: "fa-rotate", revoke: "fa-rotate-left", link: "fa-link", delete: "fa-trash", purchase: "fa-check", repair: "fa-wrench", refund: "fa-rotate-left", reset: "fa-eraser", detach: "fa-link-slash" };

function heading(subject, record) {
  const tree = record.definition;
  return `<header>${tree?.img ? `<img alt="" src="${escape(tree.img)}">` : '<i class="fas fa-sitemap"></i>'}
    <div><small>${escape(subject.name)}</small><strong>${escape(tree?.name || record.name)}</strong></div></header>`;
}

function hint(record, option) {
  const empty = !record.acquisitions.length && !Object.values(record.grants ?? {}).some(Boolean);
  return t(option.action === "detach" && empty ? "AdminDetachEmpty" : option.key + "Hint");
}

function openDialog(title, content, confirm, kind = confirm?.action ?? "choose", bind) {
  return new Promise(resolve => {
    const buttons = { cancel: { label: kind === "report" ? t("ReportClose") : game.i18n.localize("GUM.Common.Cancel"), callback: () => resolve(null) } };
    if (confirm) buttons.apply = {
      label: t(confirm.key), icon: `<i class="fas ${icons[confirm.action]}"></i>`, callback: () => resolve(true)
    };
    const dialog = new Dialog({
      title, content: `<section class="ta-body">${content}</section>`,
      buttons, default: "cancel", close: () => resolve(null),
      render: html => bind ? bind(html) : html.find("[data-admin-choice]").on("click", event => {
        event.preventDefault();
        resolve(Number(event.currentTarget.dataset.adminChoice));
        void dialog.close();
      })
    }, { classes: ["dialog", "gum-talent-admin", "ta-" + kind], width: 490, height: "auto" });
    dialog.render(true);
  });
}

export async function chooseTalentAction(subject, record, options) {
  const actions = options.map((option, index) => {
    const { action, key, name } = option;
    return `<button type="button" data-admin-choice="${index}" class="ta-${action}">
      <i class="fas ${icons[action]}"></i><span><strong>${escape(t(key))}${name ? " · " + escape(name) : ""}</strong>
      <small>${escape(hint(record, option))}</small></span><i class="fas fa-chevron-right"></i></button>`;
  });
  const index = await openDialog(t("ManageTree"), heading(subject, record) + actions.join(""));
  return index == null ? null : options[index];
}

export function confirmTalentAction(subject, plan, pending) {
  const { record, option, budgets } = plan;
  const { action, key } = option;
  const list = (title, names, icon) => names.length
    ? `<div class="ta-list"><b>${escape(t(title))}</b>${names.map(name =>
      `<div><i class="fas ${icon}"></i>${escape(name)}</div>`).join("")}</div>` : "";
  const rows = budgets.map(({ budget, total, spent }) => {
    const after = action === "refund" ? total : action === "repair" ? total - spent : 0;
    return `<tr><th>${escape(t(budget === "quantity" ? "Quantity" : "Points"))}</th>
      <td>${escape(total)}</td><td>${escape(spent)}</td><td>${total - spent}</td><td>${escape(after)}</td></tr>`;
  });
  const columns = ["AdminGranted", "Invested", "Remaining", "AdminAfter"];
  const table = rows.length ? `<table><thead><tr><th></th>${columns.map(k =>
    `<th>${escape(t(k))}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>` : "";
  const repair = action === "repair";
  const body = `${heading(subject, record)}<p>${escape(hint(record, option))}</p>${table}
    ${list(repair ? "RepairBenefits" : "RemoveBenefits", plan.names, repair ? "fa-plus" : "fa-minus")}
    ${list("KeepBenefits", plan.preserved, "fa-check")}
    ${pending ? `<p>${escape(t("AdminDiscard"))}</p>` : ""}`;
  return openDialog(t(key), body, option);
}

export function showTalentReport(subject, report) {
  const counts = [["CheckedTrees", report.trees], ["CheckedPurchases", report.purchases], ["Findings", report.findings.length]];
  const summary = counts.map(([key, value]) =>
    `<div><strong>${escape(value)}</strong><small>${escape(t(key))}</small></div>`).join("");
  const groups = [["error", "ReportErrors", "fa-circle-xmark"], ["warning", "ReportWarnings", "fa-triangle-exclamation"],
    ["info", "ReportInfo", "fa-circle-info"]];
  const sections = groups.map(([severity, label, icon]) => {
    const rows = report.findings.filter(row => row.severity === severity).map(({ owner, tree, talent, key, difference }) => {
      const path = [owner, tree, talent].filter(Boolean).join(" · ");
      const detail = [game.i18n.format("GUM.Talents." + key, { name: talent }), difference?.nameChanged && difference.currentName,
        difference?.levelChanged && `${t("Level")} ${difference.acquiredLevel} → ${difference.currentLevel}`].filter(Boolean).join(" · ");
      return `<li><strong>${escape(path)}</strong><small>${escape(detail)}</small></li>`;
    });
    if (!rows.length) return "";
    return `<section class="ta-findings ta-${severity}"><b><i class="fas ${icon}"></i>${escape(t(label))} · ${rows.length}</b>
      <ul>${rows.join("")}</ul></section>`;
  }).join("");
  const clear = `<p class="ta-clear"><i class="fas fa-circle-check"></i> ${escape(t("IntegrityClear"))}</p>`;
  const header = heading({ name: t("CheckTrees") }, { definition: subject });
  return openDialog(t("CheckTrees"), header + `<div class="ta-counts">${summary}</div>` + (sections || clear), null, "report");
}

export function reviewTalentPurchase(subject, tree, budgets, items, cost) {
  const columns = ["CurrentBalance", "PurchaseCost", "Remaining"];
  const rows = Object.entries(budgets).map(([budget, { available, drafted, balance }]) =>
    `<tr><th>${escape(t(budget === "quantity" ? "Quantity" : "Points"))}</th>
      <td>${escape(available)}</td><td>${escape(drafted)}</td><td>${escape(balance)}</td></tr>`);
  const table = `<table><thead><tr><th></th>${columns.map(key =>
    `<th>${escape(t(key))}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
  const entries = items.map(({ reward, details, price, replacement }) =>
    `<li>${reward.img ? `<img src="${escape(reward.img)}" alt="">` : '<i class="fas fa-sitemap"></i>'}
      <div><strong>${escape(reward.name)}</strong>
      ${details.length ? `<small>${escape(details.join(" · "))}</small>` : ""}
      ${replacement ? `<small class="ta-replace"><i class="fas fa-angles-down"></i> ${escape(replacement)}</small>` : ""}</div>
      <strong class="ta-price">${escape(price)}</strong></li>`);
  const body = `${heading(subject, { definition: tree })}${table}
    ${cost ? `<p class="ta-cost">${escape(cost)}</p>` : ""}
    <section class="ta-purchases"><b>${escape(t("CheckedPurchases"))} · ${items.length}</b><ul>${entries.join("")}</ul></section>`;
  return openDialog(t("Confirm"), body, { key: "Review", action: "purchase" });
}

function metric(label, value) {
  return `<div><strong>${escape(value)}</strong><small>${escape(t(label))}</small></div>`;
}

export function reviewTreeVersion(subject, record, state, changes, spent, transition) {
  const current = record.definitionVersion ?? (record.definition ? 1 : 0);
  const key = record.definition && state.changed ? "UpdateVersion" : "SaveVersion";
  const version = state.changed ? `v${current} → v${current + 1}` : `v${current || 1}`;
  const summary = metric("VersionLabel", version) + metric("CheckedPurchases", record.acquisitions.length)
    + metric("Invested", spent || "—");
  const rows = changes.map(({ key, name, installed, price }) => {
    const icon = { AddedNode: "fa-plus", RemovedNode: "fa-minus", PriceChange: "fa-coins",
      NameChange: "fa-pen", ChangedTiers: "fa-layer-group" }[key] ?? "fa-sliders";
    return `<li><i class="fas ${icon}"></i><div><strong>${escape(name || t(key))}</strong>
      <small>${escape([name && t(key), installed && t("State.acquired")].filter(Boolean).join(" · "))}</small></div>
      ${price ? `<strong class="ta-price">${escape(price)}</strong>` : ""}</li>`;
  });
  const message = state.problem ? t(state.problem) : game.i18n.format("GUM.Talents.VersionConfirm", { name: state.live.name });
  const body = heading(subject, record) + `<div class="ta-counts">${summary}</div>
    ${transition ? `<p class="ta-cost">${escape(transition)}</p>` : ""}
    ${rows.length ? `<section class="ta-purchases"><b>${escape(t("PreviewVersion"))} · ${rows.length}</b><ul>${rows.join("")}</ul></section>` : ""}
    <p class="${state.problem ? "ta-danger" : ""}">${escape(message)}</p>`;
  if (state.problem) return openDialog(t("PreviewVersion"), body, null, "report");
  return openDialog(t(key), body, { key, action: "sync" });
}

export function reviewRevocation(subject, tree, entry, refund, previous, keep) {
  const node = tree.system.nodes.find(n => n.id === entry.nodeId);
  const level = entry.level != null ? ` · ${t("Level")} ${entry.level}` : "";
  const effect = entry.effect?.name;
  const name = entry.linkedName || entry.name || node?.reward.name;
  const body = heading(subject, { definition: tree }) + `
    <section class="ta-purchases"><b>${escape(t(keep ? "UnlinkOnly" : "RemoveBenefits"))}</b>
    <ul><li>${node?.reward.img ? `<img src="${escape(node.reward.img)}" alt="">` : '<i class="fas fa-rotate-left"></i>'}
      <div><strong>${escape(name + level)}</strong>
      ${effect && effect !== name ? `<small>${escape(effect)}</small>` : ""}
      ${previous ? `<small class="ta-replace"><i class="fas fa-angles-up"></i> ${escape(t("RestoredTalent"))} · ${escape(previous)}</small>` : ""}
      </div></li></ul></section>
    <p class="ta-cost">${escape(t("RefundAmount"))} · <strong>${escape(refund)}</strong></p>
    ${keep ? `<p>${escape(t("KeepLinkedItem"))}</p>` : ""}`;
  return openDialog(t("Revoke"), body, { key: "Revoke", action: "revoke" });
}

export async function chooseLinkedItem(subject, node, items, proposed) {
  const candidates = items.map(item => ({
    id: item.id, name: item.name, img: item.img, level: talentRewardLevel(item), key: normalizePurposeSearch(item.name)
  })).sort((a,b) => Number(b.id === proposed) - Number(a.id === proposed) || a.name.localeCompare(b.name, game.i18n.lang));
  const body = heading(subject, { definition: node.reward }) + `
    <p>${escape(t("LinkHint"))}</p>
    <input type="search" aria-label="${escape(t("SearchName"))}" placeholder="${escape(t("SearchName"))}">
    <div class="ta-candidates"></div>`;
  let selected;
  const accepted = await openDialog(t("LinkExisting"), body, { key: "LinkAction", action: "link" }, "link", html => {
    const field = html.find("input[type=search]")[0];
    const list = html.find(".ta-candidates")[0];
    const apply = html.find(".dialog-buttons .apply");
    const draw = () => {
      const terms = normalizePurposeSearch(field.value).split(/\s+/);
      const matches = candidates.filter(item => terms.every(term => item.key.includes(term)));
      if (!matches.some(item => item.id === selected)) selected = null;
      apply.prop("disabled", !selected);
      list.innerHTML = matches.map(item => `<button type="button" data-link-id="${escape(item.id)}" aria-pressed="${item.id === selected}">
        <img loading="lazy" alt="" src="${escape(item.img)}"><span><strong>${escape(item.name)}</strong>
        <small>${escape([item.level != null && t("Level") + " " + item.level, item.id === proposed && t("SuggestedItem")].filter(Boolean).join(" · "))}</small></span>
        <i class="${selected === item.id ? "fas fa-check" : "far fa-circle"}"></i></button>`).join("") || `<p>${escape(t("NoResults"))}</p>`;
    };
    list.addEventListener("click", event => {
      const button = event.target.closest("[data-link-id]");
      if (!button) return;
      selected = button.dataset.linkId;
      draw();
    });
    field.addEventListener("input", draw);
    field.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); }
    });
    draw();
    field.focus();
  });
  return accepted && selected;
}

export function confirmProgressDeletion(items, rows) {
  const warning = game.i18n.format("GUM.Talents.DeleteProgressWarning", { count: items.length });
  const details = rows.map(row => {
    const amounts = [["Points", row.points, row.leftPoints], ["Quantity", row.quantity, row.leftQuantity]]
      .filter(([, spent, left]) => spent || left)
      .map(([unit, spent, left]) => `<tr><th>${escape(t(unit))}</th><td>${escape(spent)}</td><td>${escape(left)}</td></tr>`);
    return `<section class="ta-loss"><strong>${escape(row.name)}</strong>
      <small>${escape(game.i18n.format("GUM.Talents.DeleteProgressSummary", row))}</small>
      ${amounts.length ? `<table><thead><tr><th></th><th>${escape(t("Invested"))}</th><th>${escape(t("Remaining"))}</th></tr></thead>
      <tbody>${amounts.join("")}</tbody></table>` : ""}</section>`;
  });
  const body = `<header><i class="fas fa-triangle-exclamation"></i><strong>${escape(warning)}</strong></header>${details.join("")}`;
  return openDialog(t("DeleteProgressTitle"), body, { key: "DeleteItems", action: "delete" });
}
