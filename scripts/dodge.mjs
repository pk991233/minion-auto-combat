import {hasCondition, incapacitated, isDodgeEffect} from "./conditions.mjs";
import {sceneLength, walkSpeed} from "./movement.mjs";
import {ID} from "./profile.mjs";

function dodgeStart(actor) {
  const combat = game.combat;
  if (!combat?.started || !combat.combatant || !combat.turns.some(c => c.actor?.uuid === actor?.uuid)) return null;
  return {combat: combat.id, round: combat.round, turn: combat.turn, combatant: combat.combatant.id};
}

export function registerDodgeTiming() {
  Hooks.on("preCreateActiveEffect", effect => {
    if (effect.parent?.documentName !== "Actor" || !isDodgeEffect(effect)) return;
    const start = dodgeStart(effect.parent);
    if (start) effect.updateSource({[`flags.${ID}.dodgeStart`]: start});
  });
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
  if (!start) return true; // Legacy or out-of-combat marker: respect its own duration.
  const combat = game.combat;
  if (combat?.id !== start.combat || !combat.started) return false;
  const defenderTurn = combat.turns.findIndex(c => c.token?.uuid === target.document.uuid);
  if (defenderTurn < 0) return true;
  const originTurn = combat.turns.findIndex(c => c.id === start.combatant);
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
    return [...modes.values()].some(mode => {
      const detection = CONFIG.Canvas.detectionModes[mode.id];
      const isSight = detection?.type === sight && !blinded && !vision.isBlinded;
      return (isSight || mode.id === "blindsight") && detection?.testVisibility(vision, mode, config);
    });
  } finally {
    if (temporary) vision.destroy();
  }
}
