import {hasCondition, incapacitated, isDodgeEffect} from "./conditions.mjs";
import {distance, sceneLength, walkSpeed} from "./movement.mjs";
import {ID} from "./profile.mjs";
import {turnMembers} from "./turns.mjs";

function dodgeStart(actor) {
  const combat = game.combat;
  const inCombat = combat?.started && combat.turns.some(slot =>
    turnMembers(combat, slot).some(c => c.actor?.uuid === actor?.uuid));
  return {use: foundry.utils.randomID(), combat: inCombat ? combat.id : null, time: game.time.worldTime};
}

function dodgeUse(effect) {
  return effect.getFlag(ID, "dodgeStart")?.use ?? effect.uuid;
}

// Store the effects present at the actual start of this token's turn in the
// same Combat update. Reordering initiative does not start a turn, and a new
// use of Dodge can reuse the same system status document ID.
function recordTurnStart(combat, changes, options) {
  if (options.turnEvents === false || options.direction === -1 || !("round" in changes || "turn" in changes)) return;
  const round = changes.round ?? combat.round;
  const turn = "turn" in changes ? changes.turn : combat.turn;
  if (!round || turn == null || !combat.turns.length) return;
  const count = combat.turns.length;
  const end = round * count + turn;
  const previous = combat.started ? combat.round * count + (combat.turn ?? -1) : count - 1;
  // A manual advance can cross several turns. Each combatant needs at most one snapshot.
  for (let slot = Math.max(previous + 1, end - count + 1); slot <= end; slot++) {
    for (const defender of turnMembers(combat, combat.turns[slot % count])) {
      if (!defender?.actor) continue;
      const uses = Array.from(defender.actor.allApplicableEffects()).filter(isDodgeEffect).map(dodgeUse);
      if (uses.length) foundry.utils.setProperty(changes, `flags.${ID}.expiredDodge.${defender.id}`, uses);
    }
  }
}

export function registerDodgeTiming() {
  Hooks.on("preCreateActiveEffect", effect => {
    if (effect.parent?.documentName !== "Actor" || !isDodgeEffect(effect)) return;
    effect.updateSource({[`flags.${ID}.dodgeStart`]: dodgeStart(effect.parent)});
  });
  Hooks.on("preUpdateCombat", recordTurnStart);
  Hooks.on("preUpdateActiveEffect", (effect, changes) => {
    if (changes.disabled === false && effect.disabled && isDodgeEffect(effect)) {
      foundry.utils.setProperty(changes, `flags.${ID}.dodgeStart`, dodgeStart(effect.parent));
    }
  });
}

function dodgeInEffect(effect, target) {
  if (!effect.active) return false;
  const remaining = effect.duration.remaining;
  if (Number.isFinite(remaining) && remaining <= 0) return false;
  const start = effect.getFlag(ID, "dodgeStart");
  const combat = game.combat;
  if (start?.combat && (combat?.id !== start.combat || !combat.started)) return false;
  const members = combat?.started ? combat.turns.map(slot => turnMembers(combat, slot)) : [];
  const defender = members.flat().find(c => c.token?.uuid === target.document.uuid);
  if (defender && combat.getFlag(ID, "expiredDodge")?.[defender.id]?.includes(dodgeUse(effect))) return false;
  if (!start) return true;
  if (start.use) {
    if (start.combat) return !!defender;
    return game.time.worldTime - start.time < CONFIG.time.roundTime;
  }
  // Support in-progress effects from the earlier v0.1.4 preview.
  if (!defender) return false;
  const defenderTurn = members.findIndex(group => group.includes(defender));
  const originTurn = members.findIndex(group => group.some(c => c.id === start.combatant));
  const expiresRound = start.round + Number(defenderTurn <= (originTurn < 0 ? start.turn : originTurn));
  return combat.round < expiresRound || (combat.round === expiresRound && combat.turn < defenderTurn);
}

export function dodgeApplies(target, attacker) {
  const actor = target.actor;
  if (!hasCondition(actor, "dodging") || incapacitated(actor) || walkSpeed(target) <= 0) return false;
  const markers = actor.appliedEffects.filter(isDodgeEffect);
  // Some integrations supply a prepared status without an owning Active Effect.
  if (markers.length && !markers.some(effect => dodgeInEffect(effect, target))) return false;
  return !attacker || canSeeAttacker(target, attacker);
}

function canSeeAttacker(defender, attacker) {
  if (attacker.document.hidden) return false;
  const blinded = hasCondition(defender.actor, "blinded");
  const modes = new Map(defender.detectionModes.map(mode => [mode.id, mode]));
  const senses = defender.actor.system.attributes.senses;
  const ranges = senses?.ranges ?? senses;
  function addMode(id, range) {
    const current = modes.get(id);
    if (range > 0 && (!current || (id === "basicSight" && current.enabled && !current.range))) {
      modes.set(id, {id, range, enabled:true});
    }
  }
  addMode("blindsight", sceneLength(ranges?.blindsight, senses?.units));
  addMode("seeAll", sceneLength(ranges?.truesight, senses?.units));
  addMode("basicSight", sceneLength(ranges?.darkvision, senses?.units));
  addMode("lightPerception", Infinity);
  // An unlit-map setup with token vision turned off has no lighting requirement.
  if (!canvas.visibility.tokenVision) modes.set("basicSight", {id:"basicSight", range:Infinity, enabled:true});

  // A GM normally controls neither combatant. Test only the defender's senses,
  // using a detached vision source when Foundry hasn't created one for this token.
  const temporary = !defender.vision?.los;
  const vision = temporary
    ? new CONFIG.Canvas.visionSourceClass({sourceId:`${ID}.${defender.sourceId}`, object:defender})
    : defender.vision;
  try {
    if (temporary) {
      Object.assign(vision.blinded, defender._getVisionBlindedStates());
      const data = defender._getVisionSourceData();
      if (!defender.hasSight && modes.get("lightPerception")?.enabled) data.lightRadius = canvas.dimensions.maxR;
      vision.initialize(data);
    }
    const config = canvas.visibility._createVisibilityTestConfig(attacker.center, {
      object:attacker, tolerance:Math.min(attacker.w, attacker.h) / 4
    });
    const sight = foundry.canvas.perception.DetectionMode.DETECTION_TYPES.SIGHT;
    const separation = defender.document.elevation === attacker.document.elevation ? 0 : distance(defender, attacker);
    return [...modes.values()].some(mode => {
      if (Number.isFinite(mode.range) && separation > mode.range + 0.001) return false;
      const detection = CONFIG.Canvas.detectionModes[mode.id];
      const isSight = detection?.type === sight && !blinded && !vision.isBlinded;
      return (isSight || mode.id === "blindsight") && detection?.testVisibility(vision, mode, config);
    });
  } finally {
    if (temporary) vision.destroy();
  }
}
