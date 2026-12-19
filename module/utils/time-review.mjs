import { BATCH_LIMIT } from "./temporal-clock.mjs";

// Allocate the shared pulse budget in service order before grouping for display.
export function pendingReview(rows, decision = 'apply') {
  const groups = new Map();
  let budget = BATCH_LIMIT, total = 0, ready = 0, manual = 0, discarded = 0;
  const actions = [];
  for (const [index,{actor, item, state, problem, reviewRecovery, reviewPaused}] of rows.entries()) {
    // Keep the approved budget stable if a source changes while the dialog is open.
    const recovery = reviewRecovery === undefined ? item.flags.gum.periodic.recovery : reviewRecovery;
    const paused = reviewPaused ?? item.flags.gum.manual_override;
    const mode = problem || (state.interrupted ? "Interrupted" : paused ? "Paused"
      : recovery ? "Bulk" : "Batch");
    const count = state.pending;
    const eligible = mode === "Bulk" || mode === "Batch";
    const requested = typeof decision === "string" ? (!problem && decision)
      : decision?.choices?.[index] ?? (problem && decision?.protected?.[index]);
    let action = "keep", next = 0;
    if (requested === "manual") {
      action = "manual";
      manual += count;
    } else if (requested === "ack" && state.interrupted && !problem) {
      action = "ack";
      manual++;
    } else if (problem && requested === "discard") {
      action = "discard";
      discarded += count;
    } else if (problem && requested === "recover" && !state.interrupted
        && ["hp","fp"].includes(state.pendingSource?.recovery)) {
      action = "recover";
      next = count;
    } else if (requested === "apply" && eligible) {
      action = "apply";
      next = mode === "Bulk" ? count : Math.min(count,budget);
      if (mode === "Batch") budget -= next;
    }
    actions.push({action,next});
    total += count;
    ready += next;
    const group = groups.get(actor.uuid) ?? { name:actor.name, img:actor.img, lines:[] };
    if (eligible) group.eligible = true;
    group.lines.push({
      name:problem && state.pendingSource?.name || item.name,
      source:item.equipmentOrigin?.gearName || state.pendingSource?.gearName, count, next, mode,
      index, eligible, interrupted:!!state.interrupted, action, protected:!!problem,
      recovery:problem && !state.interrupted && state.pendingSource?.recovery,
      amount:state.pendingSource?.amount,
      resource:recovery === "hp" ? "HP" : recovery === "fp" ? "FP" : null
    });
    groups.set(actor.uuid, group);
  }
  return { groups:[...groups.values()], total, ready, actions, manual, discarded, remaining:total-ready-manual-discarded };
}

export function timeLandscape(prefix = "") {
  const trees = Array.from({length:50}, (_, i) => {
    const x = 395 + i * 6, h = (12 + Math.abs(x-581)*.32)*(1+.45*Math.sin(i*8));
    return { transform:"translate(" + x + " " + (113-h) + ") scale(" + h/42 + ")" };
  });
  return { prefix, trees };
}
