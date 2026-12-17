// Only infer a condition from the exact name of an active, untagged effect.
const names = {
  poisoned: ["中毒"], blinded: ["目盲","失明"], restrained: ["束縛","受束縛","束缚"],
  prone: ["伏地","倒地"], grappled: ["擒抱","被擒抱"], frightened: ["恐懼","恐慌","恐惧"],
  charmed: ["魅惑","受魅惑"], incapacitated: ["失能","無力化"],
  paralyzed: ["麻痺","麻痹"], petrified: ["石化"], stunned: ["震懾","震慑","暈眩"],
  unconscious: ["昏迷","失去意識"], sleeping: ["睡眠","沉睡"],
  dead: ["死亡"], dodging: ["dodge","閃避","闪避"]
};
const aliases = new Map();
for (const [id, labels] of Object.entries(names)) {
  for (const label of [id, ...labels]) aliases.set(label, id);
}

function namedCondition(effect) {
  return !effect.statuses.size && aliases.get(effect.name?.trim().toLowerCase());
}

export function isDodgeEffect(effect) {
  return effect.statuses.has("dodging") || effect.statuses.has("dodge") || namedCondition(effect) === "dodging";
}

export function hasCondition(actor, id) {
  if (actor.statuses.has(id) || (id === "dodging" && actor.statuses.has("dodge"))) return true;
  if (actor.system.traits?.ci?.value?.has(id)) return false;
  return actor.appliedEffects.some(effect => namedCondition(effect) === id);
}

export const hasAny = (actor, ids) => ids.some(id => hasCondition(actor, id));
export const incapacitated = actor => hasAny(actor, ["incapacitated","unconscious","sleeping","dead","paralyzed","petrified","stunned"]);

export async function clearProne(actor) {
  if (actor.statuses.has("prone")) await actor.toggleStatusEffect("prone", {active:false});
  const markers = actor.effects.filter(effect => effect.active && namedCondition(effect) === "prone" && !effect.changes.length);
  if (markers.length) await actor.deleteEmbeddedDocuments("ActiveEffect",markers.map(effect=>effect.id));
}

// Token UUIDs and synthetic Actors identify the exact source. A world Actor
// identifies a token only when it has a single instance on the current scene.
function originToken(effect) {
  if (!effect.origin) return;
  let doc = fromUuidSync(effect.origin, {strict:false});
  while (doc) {
    if (doc.documentName === "Token") return canvas.tokens.get(doc.id)?.document.uuid === doc.uuid ? doc.object : undefined;
    if (doc.documentName === "Actor") {
      if (doc.isToken) { doc = doc.token; continue; }
      const tokens = canvas.tokens.placeables.filter(t => t.actor?.uuid === doc.uuid);
      return tokens.length === 1 ? tokens[0] : undefined;
    }
    doc = doc.parent;
  }
}

export function conditionSources(token, id) {
  if (!hasCondition(token.actor, id)) return [];
  const sources = new Set();
  for (const effect of token.actor.appliedEffects) {
    if (!effect.statuses.has(id) && namedCondition(effect) !== id) continue;
    const source = originToken(effect);
    if (source && source !== token) sources.add(source);
  }
  return [...sources];
}
