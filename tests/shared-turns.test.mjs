import assert from "node:assert/strict";
import {test} from "node:test";
import {createTurnRunner, turnMembers} from "../scripts/turns.mjs";
import {strike} from "../scripts/attack.mjs";

function setup({leader="a",auto=["a","b"],group=true,callback,legacy=false}={}) {
  const scene={id:"field"};
  const members=["a","b","t"].map(id=>{
    const uuid="Token."+id, flags={};
    const effects=auto.includes(id)?[{id:"effect"+id, active:true, getFlag:()=>uuid}]:[];
    const actor={type:"npc",effects,system:{attributes:{hp:{value:100}}},
      appliedEffects:[],statuses:new Set(),items:[{type:"weapon",id:"item"+id,
        system:{activities:[{type:"midiAttack",id:"strike"}]}}]};
    const token={id, name:id, document:{uuid,parent:scene,getFlag:()=>[{key:"item"+id+".strike",count:id==="b"?2:1}]}, actor};
    return {id,tokenId:id,token:token.document,object:token,actor,
      getFlag:(_,k)=>flags[k], async setFlag(_,k,v) {flags[k]=v;}};
  });
  const [a,b,t]=members;
  const first=leader==="a"?a:b,second=first===a?b:a;
  const events=[],notices=[];
  const combat={id:"fight",round:1,scene,started:true,combatant:first,
    turns:group?[first,t]:[first,second,t],combatants:new Map(members.map(c=>[c.id,c])),
    getFlag:()=>group?[[first.id,second.id]]:[],
    async nextTurn(){events.push("next");}};
  if (!legacy) combat.getSharedTurnMembers=c=>group&&c===first?[first,second]:[c];
  globalThis.canvas={ready:true,scene,tokens:new Map(members.map(c=>[c.id,c.object]))};
  globalThis.game={user:{isActiveGM:true},combat,paused:false,modules:new Map([["shared-token-turns",{active:group}]])};
  globalThis.ui={notifications:{info:s=>notices.push(s),warn:s=>notices.push(s),error:s=>assert.fail(s)}};
  const runner=createTurnRunner(async(token,rows,guard)=>{
    assert.ok(guard());
    assert.equal(rows[0].key,"item"+token.id+".strike");
    events.push(token.id+rows[0].count);
    const result=await callback?.({token,combat,runner,a,b,t,events,guard});
    events.push(token.id+" done");
    return result;
  });
  return {a,b,t,combat,runner,events,notices,run:()=>runner.schedule(combat)};
}

for (const leader of ["a","b"]) test("H02: "+leader+" leads, both NPCs finish before a single handoff",async()=>{
  const {combat,run,events}=setup({leader,callback:async({runner,combat})=>{
    await runner.schedule(combat); // nested effect updates must not start a duplicate
    await new Promise(resolve=>setImmediate(resolve));
  }});
  await Promise.all([run(),run(),run()]);
  const expected=leader==="a"?["a1","a done","b2","b done","next"]:["b2","b done","a1","a done","next"];
  assert.deepEqual(events,expected);
  await run();
  assert.deepEqual(events,expected);
  combat.round++;
  await run();
  assert.deepEqual(events,[...expected,...expected]);
});

test("old tracker flags work when the group accessor is not installed",async()=>{
  const {run,events}=setup({legacy:true});
  await run();
  assert.deepEqual(events,["a1","a done","b2","b done","next"]);
});

test("without sharing, only the current NPC acts, and each turn advances once",async()=>{
  const {b,combat,events,run}=setup({group:false,legacy:true});
  await run();
  assert.deepEqual(events,["a1","a done","next"]);
  combat.combatant=b;
  await run();
  assert.deepEqual(events.slice(3),["b2","b done","next"]);
});

test("both a manual leader and a manual companion keep the slot open",async()=>{
  for (const single of ["a","b"]) {
    const {run,events}=setup({auto:[single]});
    await run(); await run();
    assert.deepEqual(events,[single+(single==="a"?1:2),single+" done"]);
  }
});

test("a dead, defeated or incapacitated companion is skipped, one handoff",async()=>{
  for (const condition of ["dead","defeated","stunned"]) {
    const {run,events,b}=setup();
    if(condition==="dead") b.actor.system.attributes.hp.value=0;
    if(condition==="defeated") b.defeated=true;
    if(condition==="stunned") b.actor.statuses.add("stunned");
    await run();
    assert.deepEqual(events,["a1","a done","next"]);
  }
});

test("pause, roster edit, scene change, manual advance, cancelled attack or disabled effect stop the job",async()=>{
  for(const stop of [
    ()=>{game.paused=true;}, ({combat})=>{combat.getSharedTurnMembers=c=>[c];},
    ()=>{canvas.scene={id:"other"};}, ({combat,t})=>{combat.combatant=t;},
    ()=>false, ({runner,a})=>runner.cancelEffect(a.actor.effects[0])
  ]){
    const {run,events}=setup({callback:stop});
    await run();
    assert.deepEqual(events,["a1","a done"]);
  }
});

test("invalid second profile gives the GM control, fixing it does not repeat the first attack",async()=>{
  const {b,events,notices,run}=setup();
  const plan=b.token.getFlag;
  b.token.getFlag=()=>[{key:"missing",count:1}];
  await run();
  assert.equal(notices.length,1);
  assert.deepEqual(events,["a1","a done"]);
  b.token.getFlag=plan;
  await run();
  assert.deepEqual(events,["a1","a done","b2","b done","next"]);
});

test("auto-only group stops after its full roster, no infinite round",async()=>{
  const {combat,events,notices,run}=setup();
  combat.turns=[combat.combatant];
  await run();
  assert.deepEqual(events,["a1","a done","b2","b done"]);
  assert.equal(notices.length,1);
});

test("inactive GM and paused client take no action",async()=>{
  const {run,events,combat}=setup();
  game.user.isActiveGM=false;
  await run();
  game.user.isActiveGM=true;
  game.paused=true;
  await run();
  assert.deepEqual(events,[]);
  assert.equal(turnMembers(combat).length,2);
});

function midiFixture(options) {
  const fixture=setup(options);
  const {t}=fixture;
  t.actor.system.attributes.ac={value:10};
  game.modules.set("midi-qol",{active:true});
  globalThis.foundry={utils:{randomID:()=>crypto.randomUUID()}};
  globalThis.ChatMessage={getSpeaker:({token})=>token.uuid};
  globalThis.Hooks={on(){return 1;},off(){}};
  const uses=[];
  globalThis.MidiQOL={async completeActivityUse(uuid,usage,dialog,message) {
    assert.deepEqual(usage.midiOptions.targetUuids,[t.token.uuid]);
    uses.push({speaker:message.data.speaker,options:usage.midiOptions.workflowOptions});
    return {};
  }};
  async function hit(c,type="action",kind="midiAttack") {
    const activity={type:kind,uuid:c.id+".attack",midiProperties:{},activation:{type}};
    await strike(c.object,t.object,{item:c.actor.items[0],activity},{},()=>true);
    return uses.at(-1).options;
  }
  return {...fixture,uses,hit};
}

test("H02: repeated shared attacks must not consume a reaction or ask for one next round",async()=>{
  for(const leader of ["a","b"]) {
    const {combat,hit,uses}=midiFixture({leader});
    const runner=createTurnRunner(async(token,rows)=>{
      for(let n=0;n<rows[0].count;n++) await hit(combat.combatants.get(token.id));
    });
    for(combat.round=1;combat.round<=3;combat.round++) await runner.schedule(combat);
    const order=leader==="a"?["a","b","b"]:["b","b","a"];
    assert.deepEqual(uses.map(u=>u.speaker),[...order,...order,...order].map(id=>"Token."+id));
    for(const {options} of uses) assert.equal(options.notReaction,true);
  }
});

test("H02: scope the Midi option to ordinary attacks in the active group",async()=>{
  const {a,b,t,combat,hit}=midiFixture({legacy:true});
  assert.equal((await hit(b,"attack")).notReaction,true);
  assert.equal((await hit(b,"reaction")).notReaction,undefined);
  assert.equal((await hit(b,"action","midiSave")).notReaction,undefined);
  assert.equal((await hit(t)).notReaction,undefined);
  combat.combatant=t;
  assert.equal((await hit(a)).notReaction,undefined);
  const solo=midiFixture({group:false});
  assert.equal((await solo.hit(solo.a)).notReaction,undefined);
});
