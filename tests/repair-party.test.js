const test = require("node:test");
const assert = require("node:assert/strict");
const skills = require("../combat-skills.js");
const { createBattleFlow } = require("../combat-phases.js");
require("../ship-combat-data.js");

const { REPAIR_PARTY } = skills;
function shipFor(name, team = "friendly") {
  const stats = globalThis.SHIP_COMBAT_DATA[name];
  return skills.initialize({
    ...stats, label: name, team, maxHealth: stats.health, health: stats.health - 150,
    gunAttacksRemaining: stats.gunAttacksPerTurn
  });
}

test("Repair Party eligibility and loadouts match the roster", () => {
  for (const { code } of globalThis.NAVAL_UNIT_TYPES) {
    const ship = skills.initialize({ code, health: 100, maxHealth: 200, gunAttacksPerTurn: 1, gunAttacksRemaining: 1 });
    const eligible = !["SS", "SSV", "CV", "CVL", "CVE", "DD", "DE"].includes(code);
    assert.equal(skills.hasSkill(ship, REPAIR_PARTY), eligible, code);
    assert.equal(skills.canActivate(ship, REPAIR_PARTY, 0), eligible, code);
  }
  const profiles = [
    ["USS North Carolina", 0.1848, 4], ["USS Des Moines", 0.14, 3], ["USS Helena", 0.14, 2], ["USS New Orleans", 0.14, 2]
  ];
  for (const [name, healingFraction, charges] of profiles) {
    assert.deepEqual(skills.repairPartyConfig(shipFor(name)), { healingFraction, charges });
  }
  assert.deepEqual(skills.repairPartyConfig({ typeCode: "BB", shipClass: "South Dakota" }), { healingFraction: 0.1848, charges: 4 });
});

test("healing resolves only when the activating phase ends for either side", () => {
  for (const team of ["friendly", "enemy"]) {
    const flow = createBattleFlow("vs");
    if (team === "enemy") flow.advance();
    const ship = shipFor("USS North Carolina", team);
    const startingHealth = ship.health;
    assert(skills.activate(ship, REPAIR_PARTY, flow.phaseIndex));
    assert.equal(ship.health, startingHealth);
    assert.equal(skills.usesRemaining(ship, REPAIR_PARTY), 3);
    assert.deepEqual(skills.repairPartyStatus(ship, flow.phaseIndex), { active: true, cooldown: 0 });
    assert.equal(skills.activate(ship, REPAIR_PARTY, flow.phaseIndex), false);
    const otherTeam = team === "friendly" ? "enemy" : "friendly";
    assert.equal(skills.resolveRepairParty(ship, { phaseIndex: flow.phaseIndex, activeTeam: otherTeam }), 0);
    assert.equal(skills.resolveRepairParty(ship, { phaseIndex: flow.phaseIndex + 1, activeTeam: team }), 0);
    assert.equal(skills.resolveRepairParty(ship, flow), 122);
    assert.equal(ship.health, startingHealth + 122);
    assert.equal(skills.resolveRepairParty(ship, flow), 0);
    flow.advance();
    assert.deepEqual(skills.repairPartyStatus(ship, flow.phaseIndex), { active: false, cooldown: 2 });
    flow.advance();
    assert.equal(skills.canActivate(ship, REPAIR_PARTY, flow.phaseIndex), false, "blocked on the first following turn");
    flow.advance();
    flow.advance();
    assert.equal(skills.canActivate(ship, REPAIR_PARTY, flow.phaseIndex), false, "blocked on the second following turn");
    flow.advance();
    flow.advance();
    assert.equal(skills.canActivate(ship, REPAIR_PARTY, flow.phaseIndex), true);
  }
});

test("Repair Party caps healing at max HP, spends charges and leaves fires intact", () => {
  const ship = shipFor("USS Des Moines");
  const fires = [{ zone: "bow" }];
  ship.fires = fires;
  ship.health = ship.maxHealth;
  assert.equal(skills.activate(ship, REPAIR_PARTY, 0), false);
  for (let use = 0; use < 3; use += 1) {
    const phaseIndex = use * 6;
    ship.health = ship.maxHealth - 10;
    assert(skills.activate(ship, REPAIR_PARTY, phaseIndex));
    assert.equal(skills.resolveRepairParty(ship, { phaseIndex, activeTeam: ship.team }), 10);
    assert.equal(ship.health, ship.maxHealth);
    assert.deepEqual(ship.fires, [{ zone: "bow" }]);
  }
  ship.health -= 10;
  assert.equal(skills.usesRemaining(ship, REPAIR_PARTY), 0);
  assert.equal(skills.canActivate(ship, REPAIR_PARTY, 18), false);
});

test("a ship sunk before phase end stays sunk", () => {
  const ship = shipFor("USS Helena");
  assert(skills.activate(ship, REPAIR_PARTY, 0));
  ship.health = 0;
  assert.equal(skills.resolveRepairParty(ship, { phaseIndex: 0, activeTeam: ship.team }), 0);
  assert.equal(ship.health, 0);
});
