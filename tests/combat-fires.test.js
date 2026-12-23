const test = require("node:test");
const assert = require("node:assert/strict");
const { createCombatRules, startSalvoFires, tickFires } = require("../combat-rules.js");
const { createBattleFlow } = require("../combat-phases.js");

const attacker = { team: "friendly", mainGunCaliberMm: 127 };
const makeTarget = (code) => ({ team: "enemy", code, health: 200, maxHealth: 200, fires: [] });
const makeSalvo = (shellType, ...outcomes) => ({ shellType, shells: outcomes.map((outcome) => ({ outcome })) });
const hit = makeSalvo("HE", "penetration");
const { applyHullDamage } = createCombatRules([]);

function ignite(target, flow, rolls, salvo = hit, firingShip = attacker) {
  const random = () => {
    assert.ok(rolls.length, "unexpected random roll");
    return rolls.shift();
  };
  const fires = startSalvoFires(firingShip, target, salvo, { ...flow, random });
  assert.equal(rolls.length, 0, "unused random roll");
  return fires;
}

test("each eligible HE hit uses its caliber's fire chance", () => {
  const flow = createBattleFlow();
  for (const [mainGunCaliberMm, chance] of [[127, .04], [152, .018], [203, .045], [305, .09], [356, .065], [406, .09]]) {
    const firingShip = { ...attacker, mainGunCaliberMm };
    assert.equal(ignite(makeTarget("DD"), flow, [chance], hit, firingShip).length, 0);
    assert.equal(ignite(makeTarget("DD"), flow, [chance - .001, .5], hit, firingShip).length, 1);
  }
  assert.equal(ignite(makeTarget("DD"), flow, [], makeSalvo("AP", "penetration")).length, 0);
  assert.equal(ignite(makeTarget("DD"), flow, [], makeSalvo("HE", "miss")).length, 0);
});

test("HE non-penetrations can ignite and a burning zone is neither refreshed nor rerolled", () => {
  const target = makeTarget("BB");
  const flow = createBattleFlow();
  ignite(target, flow, [0, .03, 0, .3, 0, .6, 0, .9], makeSalvo("HE",
    "non-penetration", "penetration", "non-penetration", "penetration"));
  assert.deepEqual(target.fires.map(({ zone }) => zone), ["bow", "forward middle", "aft middle", "stern"]);
  flow.advance();
  tickFires(target, flow, applyHullDamage);
  assert.deepEqual(ignite(target, flow, [0, .03]), []);
  assert.equal(target.fires.length, 4);
  assert.equal(target.fires[0].ticksRemaining, 1);
});

test("cruiser and carrier fires tick independently at the end of the target's phase", () => {
  for (const [code, endingHealth] of [["CA", 164], ["CV", 180], ["CVL", 180], ["CVE", 180]]) {
    const flow = createBattleFlow();
    const target = makeTarget(code);
    ignite(target, flow, [0, .08, 0, .8], makeSalvo("HE", "penetration", "penetration"));
    tickFires(target, flow, applyHullDamage);
    assert.equal(target.health, 200);
    flow.advance();
    tickFires(target, flow, applyHullDamage);
    assert.equal(target.health, endingHealth);
    assert.deepEqual(target.fires, []);
  }
});

test("reaction-fire ignition skips the target's current phase and ticks in its next two phases", () => {
  for (const code of ["BB", "CB", "BBV"]) {
    const flow = createBattleFlow("vs");
    const target = makeTarget(code);
    flow.advance();
    ignite(target, flow, [0, .9]);
    for (const expectedHealth of [200, 200, 182, 182, 164]) {
      tickFires(target, flow, applyHullDamage);
      assert.equal(target.health, expectedHealth);
      flow.advance();
    }
    assert.deepEqual(target.fires, []);
  }
});

test("fire damage uses max HP and stops ticking when the target sinks", () => {
  const flow = createBattleFlow();
  const target = makeTarget("BB");
  target.health = 7;
  ignite(target, flow, [0, .08, 0, .8], makeSalvo("HE", "penetration", "penetration"));
  flow.advance();
  const amounts = [];
  tickFires(target, flow, (ship, amount, source) => {
    amounts.push(amount);
    applyHullDamage(ship, amount, source);
  });
  assert.deepEqual(amounts, [18]);
  assert.equal(target.health, 0);
  assert.deepEqual(target.fires, []);
});
