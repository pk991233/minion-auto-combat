import {ID, renderHUD} from "./profile.mjs";
import {reach, selectApproach, legalTarget, strike} from "./attack.mjs";
import {registerDodgeTiming} from "./dodge.mjs";
import {createTurnRunner, turnMembers} from "./turns.mjs";
import {affordableRoute, canReach, followRoute, planRoute, routeBudget, standIfPossible, turnMovement} from "./movement.mjs";

const {schedule, cancelEffect, cancel} = createTurnRunner(takeActions);

function routeForAttack(token, approach, range, movement) {
  const {target,path} = approach;
  if (canReach(token, target, range.normal)) return [];
  const budget = routeBudget(token, movement);
  if (range.normal === range.max) {
    const route = affordableRoute(token,path,movement.history,budget);
    return route.length === path.length ? route : null;
  }
  const route = planRoute(token,target,range.normal,movement.history,budget);
  // Take the closest affordable shot on this approach, including long range.
  const lastShot = route.findLastIndex(p => canReach(token, target, range.max, p));
  if (lastShot >= 0) return route.slice(0, lastShot + 1);
  if (canReach(token, target, range.max)) return [];
  const alternate = affordableRoute(token,path,movement.history,budget);
  return alternate.length === path.length ? alternate : null;
}

async function reportDash(token) {
  const message = {
    speaker: ChatMessage.getSpeaker({actor:token.actor, token:token.document, scene:canvas.scene}),
    content: "疾走", flags: {[ID]: {action:"dash"}}
  };
  ChatMessage.applyRollMode(message, token.document.hidden ? "gmroll" : game.settings.get("core","rollMode"));
  await ChatMessage.create(message);
}

async function takeActions(token, rows, canAct) {
  const movement = turnMovement(token);
  await standIfPossible(token, movement);
  let usedAction = false;
  let pursuit;
  for (const row of rows) {
    const [itemId, activityId] = row.key.split(".");
    for (let n = 0; n < row.count; n++) {
      if (!canAct()) return;
      // Moving or spending a resource can refresh a synthetic actor's items.
      const item = token.actor.items.get(itemId);
      const activity = item?.system.activities.get(activityId);
      if (!activity) break;
      const entry = {item, activity};
      const range = reach(entry);
      if (range.max <= 0) break;
      const approach = selectApproach(token,range.max,movement.history);
      if (!approach) break;
      const target = approach.target;
      const route = routeForAttack(token, approach, range, movement);
      const canContinue = () => canAct() && legalTarget(token, target);
      if (route) await followRoute(token, target, range.normal, route, movement, canContinue);
      if (!canContinue()) return;
      if (!canReach(token, target, range.max)) {
        pursuit ??= {target, range};
        break; // Another configured weapon or cantrip may still be in range.
      }
      usedAction = true;
      pursuit = undefined;
      if (!await strike(token, target, entry, range, canAct)) return false;
    }
  }
  if (!pursuit || !canAct()) return;
  const {target, range} = pursuit;
  const canContinue = () => canAct() && legalTarget(token, target);
  if (!canContinue()) return;
  movement.dashed = !usedAction;
  const beforeStanding = movement.spent;
  if (movement.dashed) await standIfPossible(token, movement);
  if (!canContinue()) return;
  const budget = routeBudget(token,movement);
  let route = planRoute(token,target,range.normal,movement.history,budget);
  if (!route.length && range.normal < range.max) route = planRoute(token,target,range.max,movement.history,budget);
  if (movement.dashed && (route.length || movement.spent > beforeStanding)) await reportDash(token);
  await followRoute(token, target, range.normal, route, movement, canContinue);
}

Hooks.once("init",()=>{
  if (game.release.generation!==13 || game.system.id!=="dnd5e" || !/^5\./.test(game.system.version)) return;
  registerDodgeTiming();
  game.settings.register(ID,"applyDamage",{name:"自動套用傷害",hint:"命中或豁免結算後，由 dnd5e 處理抗性、免疫與暫時生命值。使用 Midi-QOL 活動時，依 Midi-QOL 世界的扣血設定。",scope:"world",config:true,type:Boolean,default:true});
  Hooks.on("renderTokenHUD",renderHUD);
  Hooks.on("combatTurnChange",schedule);
  Hooks.on("canvasReady",()=>schedule(game.combat));
  Hooks.on("ready",()=>schedule(game.combat));
  Hooks.on("pauseGame",paused=>{
    if (!paused) return schedule(game.combat);
    cancel();
  });
  Hooks.on("deleteActiveEffect",cancelEffect);
  const checkToken = uuid => {
    const combat = game.combat;
    if (uuid && turnMembers(combat).some(c => c.token?.uuid === uuid)) schedule(combat);
  };
  const checkEffect = effect => checkToken(effect.getFlag(ID, "token"));
  Hooks.on("createActiveEffect",checkEffect);
  Hooks.on("updateActiveEffect",(effect,changes)=>{
    if (changes.disabled) cancelEffect(effect);
    else if (changes.disabled === false) checkEffect(effect);
  });
  Hooks.on("updateToken",(token,changes)=>{
    if (changes.flags?.[ID]?.sequence) checkToken(token.uuid);
  });
  Hooks.on("updateCombat", (combat, changes) => {
    if (changes.flags?.["shared-token-turns"]?.groups) cancel(combat);
  });
  Hooks.on("deleteCombat",cancel);
});

