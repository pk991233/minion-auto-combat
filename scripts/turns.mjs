import {ID, enabled, marker, profile} from "./profile.mjs";
import {incapacitated} from "./conditions.mjs";

const SHARED = "shared-token-turns";

// A slot is owned by the representative. Each participant still owns its own
// token, activity choices, movement, resources and once-per-round marker.
export function turnMembers(combat, leader = combat?.combatant) {
  if (!leader) return [];
  if (typeof combat.getSharedTurnMembers === "function") return combat.getSharedTurnMembers(leader);
  // The 0.1.1 tracker also stores member IDs but has no public accessor.
  if (!game.modules?.get(SHARED)?.active) return [leader];
  const group = combat.getFlag(SHARED, "groups")?.find(ids => ids.includes(leader.id));
  if (!group) return [leader];
  const slots = new Set(combat.turns.map(c => c.id));
  return [leader, ...group.filter(id => !slots.has(id)).map(id => combat.combatants.get(id)).filter(Boolean)];
}

function current(combat, leader, round) {
  return game.user.isActiveGM && game.combat?.id === combat.id && combat.started &&
    combat.round === round && combat.combatant?.id === leader.id && !game.paused &&
    canvas.ready && !!canvas.scene && leader.token?.parent?.id === canvas.scene.id &&
    (!combat.scene || combat.scene.id === canvas.scene.id);
}

function tokenOf(c) {
  const token = canvas.tokens.get(c.tokenId);
  return token && token.document.uuid === c.token?.uuid ? token : undefined;
}

function defeated(c) {
  return c.isDefeated || c.defeated;
}

function manual(c) {
  return !defeated(c) && !enabled(tokenOf(c));
}

export function createTurnRunner(takeActions) {
  const jobs = new Map();
  const chains = new Map();

  async function run(combat, leader, members, job) {
    const {round} = job;
    const stillHere = () => {
      if (job.cancelled || !current(combat, leader, round)) return false;
      const now = turnMembers(combat, leader);
      return now.length === members.length && now.every((c, i) => c.id === members[i].id);
    };
    let acted = false;
    for (const c of members) {
      if (!stillHere()) return;
      const token = tokenOf(c);
      if (!enabled(token)) continue;
      if (c.getFlag(ID, "lastRound") === round) {
        // Never repeat an interrupted attack, or hand off a partially
        // completed group while an earlier workflow still needs the GM.
        if (c.getFlag(ID, "completedRound") !== round) return;
        continue;
      }
      job.name = token.name;
      job.tokenId = token.document.uuid;
      job.effectId = marker(token).id;
      const guard = () => stillHere() && tokenOf(c) === token && enabled(token) && marker(token).id === job.effectId;
      const canAct = () => guard() && !defeated(c) && token.actor.system.attributes.hp?.value > 0 && !incapacitated(token.actor);
      const cfg = canAct() ? profile(token) : null;
      if (cfg && !cfg.valid) {
        ui.notifications.warn(token.name+"：請從 Token 的機器人按鈕指定攻擊順序。本回合交由 GM。");
        return;
      }
      // Reserve before any action, then await the whole sequence, including
      // Midi-QOL and all damage/target changes, before selecting the next NPC.
      await c.setFlag(ID, "lastRound", round);
      if (cfg && canAct() && await takeActions(token, cfg.rows, canAct) === false && canAct()) return;
      if (!guard()) return;
      await c.setFlag(ID, "completedRound", round);
      acted = true;
    }
    if (!acted || !stillHere()) return;
    // A manual member, even a non-representative, must retain its turn.
    if (members.some(manual) || members.some(c => !defeated(c) && c.getFlag(ID,"completedRound") !== round)) {
      chains.delete(combat.id);
      return;
    }
    const chain = chains.get(combat.id) ?? new Set();
    chain.add(leader.id);
    chains.set(combat.id, chain);
    const liveSlots = combat.turns.filter(c => !defeated(c));
    if (liveSlots.every(c => chain.has(c.id) && !turnMembers(combat, c).some(manual))) {
      chains.delete(combat.id);
      ui.notifications.info("場上只剩自動小怪，已完成一輪。請由 GM 推進或結束戰鬥。");
      return;
    }
    await combat.nextTurn();
  }

  function schedule(combat) {
    const leader = combat?.combatant;
    const round = combat?.round;
    for (const job of jobs.values()) {
      if (job.combatId === combat?.id && (job.leaderId !== leader?.id || job.round !== round)) job.cancelled = true;
    }
    if (!leader || !current(combat, leader, round)) return;
    const key = [combat.id,round,leader.id].join("/");
    if (jobs.has(key)) return;
    const members = turnMembers(combat, leader);
    if (members.some(manual)) chains.delete(combat.id);
    if (!members.some(c => enabled(tokenOf(c)) && c.getFlag(ID, "lastRound") !== round)) return;
    const job = {cancelled:false, combatId:combat.id, leaderId:leader.id, round, name:leader.name};
    jobs.set(key, job);
    return run(combat, leader, members, job).catch(error => {
      console.error(ID,error);
      ui.notifications.error(job.name+" 的自動戰鬥已停止，請由 GM 接手。"+error.message);
    }).finally(() => jobs.delete(key));
  }

  function cancelEffect(effect) {
    for (const job of jobs.values()) {
      if (job.tokenId === effect.getFlag(ID,"token") && job.effectId === effect.id) job.cancelled = true;
    }
  }

  function cancel(combat) {
    for (const job of jobs.values()) if (!combat || job.combatId === combat.id) job.cancelled = true;
    if (combat) chains.delete(combat.id);
    else chains.clear();
  }
  return {schedule, cancelEffect, cancel};
}
