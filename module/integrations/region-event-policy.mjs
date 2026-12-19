// Region events are broadcast to every client. The mover is not necessarily
// allowed to edit the target, and two connected GMs must not both roll.
export function canProcessRegionEvent(game, user, actor) {
  const me = game?.user;
  if (!me) return false;
  const gm = game.users?.activeGM ?? Array.from(game.users?.values?.() ?? [])
    .filter(u => u.active && u.isGM).sort((a,b) => a.id.localeCompare(b.id))[0];
  if (gm) return me.isGM === true && gm.id === me.id;
  if (!user || !(user.id ? user.id === me.id : user.isSelf)) return false;
  return me.isGM || (actor.canUserModify?.(me, "update") ?? actor.isOwner) === true;
}

// Share the queue with reconciliation. An exit must wait for any grant still
// being created, even when two different regions affect the same actor.
const queues = new WeakMap();
export function queueRegionOperation(actor, operation) {
  const previous = queues.get(actor) ?? Promise.resolve();
  const task = previous.catch(() => {}).then(operation);
  queues.set(actor, task);
  return task.finally(() => {
    if (queues.get(actor) === task) queues.delete(actor);
  });
}

const windows = new WeakMap();
let batch;
function dispatchBatch() {
  if (!batch) {
    batch = {};
    queueMicrotask(() => { batch = null; });
  }
  return batch;
}

// Snapshot before waiting in the actor queue. Combat can advance while
// resistance rolls or updates are still in flight.
export function instantWindow(behavior, event, token, game) {
  const policy = behavior.instantPolicy;
  if (!["event", "turn"].includes(policy)) return null;
  const { combat, movement, round, turn } = event.data;
  const active = combat ?? game?.combat;
  const sameScene = !active?.scene || active.scene.id === token.parent?.id;
  const inCombat = active && sameScene && (combat || active.started);
  const isTurn = policy === "turn" && inCombat;
  const stamp = isTurn || combat
    ? [active.id, round ?? active.round, turn ?? active.turn].join(":")
    : movement ?? dispatchBatch();
  const boundary = { tokenMoveIn:"tokenEnter", tokenMoveOut:"tokenExit" }[event.name] ?? event.name;
  const key = JSON.stringify([behavior.effectUuid, [...(behavior.actionIds ?? [])].sort(),
    isTurn ? "turn" : boundary, isTurn ? null : token.uuid]);
  return { stamp, key };
}

export function alreadyApplied(actor, window) {
  return !!window && windows.get(actor)?.get(window.key) === window.stamp;
}

export function recordApplication(actor, window) {
  if (!window) return;
  const history = windows.get(actor) ?? new Map();
  history.delete(window.key);
  history.set(window.key, window.stamp);
  if (history.size > 512) history.delete(history.keys().next().value);
  windows.set(actor, history);
}

// An old colorless region is activated in place. Native enter events restore
// memberships, but must never roll retroactive damage during migration.
const restoring = new WeakSet();
export function restoringRegion(region) { return restoring.has(region); }
export async function restoreRegion(region, update) {
  restoring.add(region);
  try { return await update(); }
  finally { restoring.delete(region); }
}
