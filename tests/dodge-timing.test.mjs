import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import test from "node:test";
import {dodgeApplies, registerDodgeTiming} from "../scripts/dodge.mjs";

// Model only the public document values used by the timing hooks. Both tokens
// share an actor, as they can in Foundry when Link Actor Data is enabled.
function encounter() {
  const hooks = new Map();
  globalThis.Hooks = {on: (name, callback) => hooks.set(name, callback)};
  globalThis.foundry = {utils: {randomID: randomUUID, setProperty(object, path, value) {
    const keys = path.split(".");
    const key = keys.pop();
    for (const part of keys) object = object[part] ??= {};
    object[key] = value;
  }}};
  globalThis.canvas = {scene: {grid: {units: "ft"}}};
  globalThis.CONFIG = {time: {roundTime: 6}, DND5E: {movementUnits: {ft: {conversion: 1}}}};
  const actor = {
    uuid: "Actor.test", documentName: "Actor", statuses: new Set(["dodging"]),
    system: {attributes: {movement: {walk: 30, units: "ft"}}}, appliedEffects: [],
    allApplicableEffects() { return this.appliedEffects; }
  };
  const tokens = ["a", "b", "c"].map(id => ({actor, document: {uuid: "Token." + id}}));
  const turns = tokens.map(({document}, i) => ({id: String(i), token: document, actor}));
  const expired = {};
  const combat = {id: "test", round: 0, turn: null, started: false, turns, getFlag: () => expired};
  globalThis.game = {combat, time: {worldTime: 10}};
  registerDodgeTiming();
  let start;
  const marker = {
    uuid: "ActiveEffect.dodging", parent: actor, statuses: new Set(["dodging"]),
    active: true, duration: {remaining: null}, getFlag: () => start,
    updateSource(changes) { start = changes["flags.minion-auto-combat.dodgeStart"]; }
  };
  actor.appliedEffects.push(marker);
  const use = () => hooks.get("preCreateActiveEffect")(marker);
  const turnTo = (round, turn, options = {}) => {
    const changes = {round, turn};
    hooks.get("preUpdateCombat")(combat, changes, options);
    Object.assign(expired, changes.flags?.["minion-auto-combat"]?.expiredDodge);
    Object.assign(combat, {round, turn, started: true});
  };
  return {tokens, use, turnTo, marker};
}

test("each linked token loses pre-combat Dodge on its own turn, including skipped turns", () => {
  const {tokens: [a, b, c], use, turnTo} = encounter();
  use();
  turnTo(1, 0);
  assert.deepEqual([a,b,c].map(t => dodgeApplies(t)), [false,true,true]);
  turnTo(1, 2);
  assert.deepEqual([a,b,c].map(t => dodgeApplies(t)), [false,false,false]);
});

test("reordering initiative and rewinding do not consume or renew a use", () => {
  const {tokens: [,b], use, turnTo} = encounter();
  turnTo(1, 0);
  use();
  turnTo(1, 1, {turnEvents: false});
  assert.ok(dodgeApplies(b));
  turnTo(1, 0, {direction: -1});
  turnTo(1, 1);
  assert.equal(dodgeApplies(b), false);
  turnTo(1, 0, {direction: -1});
  assert.equal(dodgeApplies(b), false);
  use();
  assert.ok(dodgeApplies(b));
});

test("timed effects and out-of-combat world time bound the benefit", () => {
  const {tokens: [a], use, marker} = encounter();
  use();
  game.time.worldTime += 5;
  assert.ok(dodgeApplies(a));
  game.time.worldTime++;
  assert.equal(dodgeApplies(a), false);
  use();
  marker.duration.remaining = 0;
  assert.equal(dodgeApplies(a), false);
});

test("a non-representative loses Dodge when the shared slot starts", () => {
  const {tokens:[a,b,c],use,turnTo} = encounter();
  const fight = game.combat;
  const [leader,companion,target] = fight.turns;
  fight.turns = [target,leader];
  fight.getSharedTurnMembers = slot => slot === leader ? [leader,companion] : [slot];
  turnTo(1,0);
  use();
  assert.ok(dodgeApplies(b));
  turnTo(1,1);
  assert.deepEqual([a,b,c].map(token => dodgeApplies(token)), [false,false,true]);
});
