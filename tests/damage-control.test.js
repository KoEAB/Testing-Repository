const test = require("node:test");
const assert = require("node:assert/strict");
const skills = require("../combat-skills.js");
const { createBattleFlow } = require("../combat-phases.js");
const { createCombatRules, startSalvoFires, tickFires, blocksNegativeStatus } = require("../combat-rules.js");
require("../ship-combat-data.js");

const { DAMAGE_CONTROL } = skills;
const combat = createCombatRules(globalThis.NAVAL_UNIT_TYPES);
const hit = { shellType: "HE", shells: [{ outcome: "penetration" }] };

function makeShip(code, team = "friendly") {
  return skills.initialize({
    code, team, health: 100, maxHealth: 120, fires: [],
    gunAttacksPerTurn: 1, gunAttacksRemaining: 1
  });
}

function ignite(ship, phaseIndex) {
  const attacker = { team: ship.team === "friendly" ? "enemy" : "friendly", mainGunCaliberMm: 127 };
  return startSalvoFires(attacker, ship, hit, { phaseIndex, activeTeam: attacker.team, random: () => 0 });
}

test("every surface class gets DCP, and neither submarine class can activate it", () => {
  for (const { code, group } of globalThis.NAVAL_UNIT_TYPES) {
    const ship = makeShip(code);
    const eligible = group !== "submarine";
    assert.equal(skills.hasSkill(ship, DAMAGE_CONTROL), eligible, code);
    assert.equal(skills.canActivate(ship, DAMAGE_CONTROL, 0), false);
    ignite(ship, 0);
    assert.equal(skills.canActivate(ship, DAMAGE_CONTROL, 0), eligible, code);
    if (!eligible) assert.equal(skills.activate(ship, DAMAGE_CONTROL, 0), false);
  }
});

test("short DCP clears all fires without healing, starts cooldown immediately, and has unlimited uses", () => {
  for (const [code, cooldown] of [["DD", 1], ["DE", 1], ["CL", 2], ["CA", 2], ["CB", 2]]) {
    const ship = makeShip(code);
    for (let use = 0; use < 5; use += 1) {
      const phase = use * 2 * cooldown;
      ship.fires.push({ zone: "bow", nextTickPhase: phase, ticksRemaining: 1, damage: 12 },
        { zone: "stern", nextTickPhase: phase, ticksRemaining: 2, damage: 12 });
      assert(skills.activate(ship, DAMAGE_CONTROL, phase), code);
      assert.equal(ship.health, 100);
      assert.deepEqual(ship.fires, []);
      tickFires(ship, { phaseIndex: phase, activeTeam: ship.team }, () => assert.fail("A cleared fire ticked"));
      assert.deepEqual(skills.damageControlStatus(ship, phase), { protection: null, cooldown });
      assert.equal(ignite(ship, phase + 1).length, 1, "A new fire can start in the enemy phase");
      assert.equal(skills.canActivate(ship, DAMAGE_CONTROL, phase + 2 * cooldown - 1), false);
      assert(skills.canActivate(ship, DAMAGE_CONTROL, phase + 2 * cooldown));
      ship.fires.length = 0;
    }
    assert.equal(skills.usesRemaining(ship, DAMAGE_CONTROL), Infinity);
  }
});

test("BB and carrier protection targets exactly the next enemy phase for Green and Red", () => {
  for (const code of ["BB", "CV", "CVL", "CVE"]) {
    for (const team of ["friendly", "enemy"]) {
      const ship = makeShip(code, team);
      const flow = createBattleFlow("vs");
      if (team === "enemy") flow.advance();
      const phase = flow.phaseIndex;
      assert.equal(ignite(ship, phase).length, 1);
      assert(skills.activate(ship, DAMAGE_CONTROL, phase));
      assert.equal(ship.fires.length, 0);
      assert.deepEqual(skills.damageControlStatus(ship, phase), { protection: "pending", cooldown: 0 });
      assert.equal(blocksNegativeStatus(ship, phase), false);
      flow.advance();
      assert.notEqual(flow.activeTeam, ship.team);
      assert.deepEqual(skills.damageControlStatus(ship, flow.phaseIndex), { protection: "active", cooldown: 0 });
      assert.equal(ignite(ship, flow.phaseIndex).length, 0);
      assert.equal(combat.applyHullDamage(ship, 10, { team: flow.activeTeam }), 10);
      assert.equal(ship.health, 90);
      flow.advance();
      const cooldownStart = flow.phaseIndex;
      assert.equal(blocksNegativeStatus(ship, cooldownStart), false);
      assert.equal(ignite(ship, cooldownStart).length, 1);
      assert.deepEqual(skills.damageControlStatus(ship, cooldownStart), { protection: null, cooldown: 2 });
      assert.equal(skills.canActivate(ship, DAMAGE_CONTROL, cooldownStart + 3), false);
      assert(skills.canActivate(ship, DAMAGE_CONTROL, cooldownStart + 4));
    }
  }
});
