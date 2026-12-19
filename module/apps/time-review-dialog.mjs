import { pendingReview, timeLandscape } from "../utils/time-review.mjs";
import { BATCH_LIMIT } from "../utils/temporal-clock.mjs";

const label = (name, data = {}) => game.i18n.format("GUM.Time." + name, data);

// Keep the dialog independent of document writes. The service revalidates
// the chosen rows under the same authority and queue as clock advances.
export async function promptTimeReview(rows) {
  const { groups, total, ready, remaining } = pendingReview(rows);
  const number = value => value.toLocaleString(game.i18n.lang);
  const protectedRows = rows.some(row => row.problem);

  const icons = { Inactive:"fa-pause", Removed:"fa-link-slash", Changed:"fa-rotate", Unavailable:"fa-triangle-exclamation", Interrupted:"fa-triangle-exclamation", Paused:"fa-pause", Bulk:"fa-heart-pulse", Batch:"fa-layer-group" };
  for (const group of groups) {
    for (const line of group.lines) {
      line.quantity = number(line.count);
      line.icon = icons[line.mode];
      line.status = label(line.mode);
      if (line.protected && line.recovery) {
        line.recoverLabel = label("RecoverOriginal", {
          amount:number(line.amount), resource:game.i18n.localize("GUM.Passage." + line.recovery.toUpperCase())
        });
      }
      if (line.mode === "Bulk" && line.resource) {
        line.status = game.i18n.localize("GUM.Passage." + line.resource) + " · " + line.status;
      }
      if (line.mode === "Batch" && line.next < line.count) {
        line.status = line.next ? label("InBatch", {count:number(line.next)}) : label("Deferred");
      }
    }
  }
  const content = await foundry.applications.handlebars.renderTemplate("systems/gum/templates/apps/time-passage.hbs", {
    ...timeLandscape("pending-"), pendingReview:true, groups, protectedOnly:!groups.some(g=>g.eligible), total:number(total),
    summary:label("Summary", { actors:groups.length, count:number(rows.length) }),
    batch:label("Ready",{count:number(ready)}), remainingLabel:label("Left",{count:number(remaining)}),
    notice:label("Notice",{limit:BATCH_LIMIT}), protectedRows
  });
  const choices = {};
  function render(html) {
    const root = html?.[0] ?? html;
    const fields = Array.from(root.querySelectorAll("[data-review-choice]"));
    const statuses = Array.from(root.querySelectorAll("[data-review-status]"));
    if (protectedRows) for (const field of fields) field.value = "keep";
    function refresh() {
      for (const field of fields) choices[field.dataset.reviewChoice] = field.value;
      const plan = pendingReview(rows,{choices});
      const summary = (key,name,count)=>root.querySelector("[data-review-"+key+"]").textContent =
        label(name,{count:number(count)});
      summary("ready","Ready",plan.ready);
      summary("manual","ManualCount",plan.manual);
      summary("discard","DiscardCount",plan.discarded);
      summary("left","Left",plan.remaining);
      for (const key of ["manual","discard"])
        root.querySelector("[data-review-"+key+"]").hidden = !(key==="manual" ? plan.manual : plan.discarded);
      fields.forEach((field,i)=>{
        const index = Number(field.dataset.reviewChoice);
        const {action,next} = plan.actions[index];
        const line = field.closest(".pending-line");
        line.dataset.action = action;
        if (line.querySelector(".Batch")) statuses[i].textContent =
          action !== "apply" ? label("Batch") : !next ? label("Deferred")
            : next < rows[index].state.pending ? label("InBatch",{count:number(next)}) : label("Batch");

      });
    }
    root.addEventListener("change",event=>{
      const select = event.target;
      if (select.dataset.reviewScope && select.value) {
        const scope = select.dataset.reviewScope === "all" ? root : select.closest("article");
        for (const field of scope.querySelectorAll("[data-eligible]")) field.value = select.value;
        select.value = "";
      }
      refresh();
    });
    refresh();
  }
  return new Promise(resolve => new Dialog({
    title: label("Title"), content, render,
    buttons: {
      later: { label: label("Later"), callback: () => resolve(null) },
      apply: { label: label("Confirm"), callback: () => resolve({choices:{...choices}}) }
    },
    default: "later", close: () => resolve(null)
  }, {
    id:"gum-time-review", classes:["dialog","gum-time-review","theme-dark"],
    width:690, height:Math.min(712, window.innerHeight - 36), minWidth:360, resizable:true
  }).render(true));
}
