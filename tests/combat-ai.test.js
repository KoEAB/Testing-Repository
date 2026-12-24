const test = require("node:test");
const assert = require("node:assert/strict");
const { createCommander, observe, elimination } = require("../combat-ai.js");
const { createCombatRules } = require("../combat-rules.js");
const { hexDistance, expectedShellDamage } = createCombatRules([]);

const red = {
  team: "enemy", id: "scout", code: "DD", column: 12, row: 8, heading: 0,
  health: 150, maxHealth: 170, movementRange: 5, concealmentRange: 7,
  gunRange: 13, shellType: "HE", moved: true
};
const green = {
  team: "friendly", id: "cruiser", code: "CA", column: 4, row: 8, heading: 90,
  health: 350, maxHealth: 350, gunRange: 16, concealmentRange: 12, fires: []
};
const sensors = {
  readiness: () => ({ ready: true }),
  visible: ship => hexDistance(red, ship) <= ship.concealmentRange,
  detectedTorpedo: projectile => hexDistance(red, projectile) <= 2 ? projectile : null,
  torpedoRange: () => 0
};
const board = {
  center: cell => ({ x: cell.column, y: cell.row }),
  distance: hexDistance, clear: () => true, reachable: () => [],
  estimate: () => 40, aim: () => ({ column: 11, row: 8 })
};

test("hidden ships, torpedoes and private enemy state cannot change observations or orders", () => {
  const hidden = { ...green, id: "unseen", column: 35 };
  const first = observe("enemy", [red, green], [], sensors);
  const second = observe("enemy", [{ ...red, lastSalvo: { target: hidden } },
    { ...green, shellType: "AP", torpedoed: true, skillUses: { radar: 2 } }, hidden],
    [{ team: "friendly", column: 8, row: 8, endpoint: red }], sensors);
  assert.deepEqual(second, first);
  assert.equal(first.contacts.length, 1);
  assert.equal(first.contacts[0].shellType, undefined);
  assert.deepEqual(createCommander(board).choose(first, 1), createCommander(board).choose(second, 1));
});

test("a spotted torpedo exposes only its observed cell and prompts evasive movement", () => {
  const fleet = [{ ...red, moved: false }, green];
  const idle = { ...sensors, readiness: () => ({ ready: false }) };
  const view = observe("enemy", fleet, [], idle);
  const danger = observe("enemy", fleet, [
    { team: "friendly", column: 13, row: 8, endpoint: green, owner: green, bearing: 160 }
  ], idle);
  assert.deepEqual(danger.threats, [{ column: 13, row: 8 }]);
  const escape = { column: 12, row: 12 };
  const commander = createCommander({ ...board, reachable: () => [escape] });
  assert.equal(commander.choose(view, 2), null);
  assert.deepEqual(commander.choose(danger, 2).move, escape);
});

test("a destroyer keeps its spotting advantage when closing would expose it", () => {
  const view = observe("enemy", [{ ...red, moved: false }, green], [], sensors);
  const commander = createCommander({
    ...board, reachable: () => [{ column: 9, row: 8 }],
    estimate: (ship, cell) => cell.column === 9 ? 47 : 40
  });
  assert.equal(commander.choose(view, 1).fire.id, green.id);
});

test("focus fire, skill activation and ammunition planning respond to observable state", () => {
  const view = observe("enemy", [red, green, { ...green, id: "damaged", health: 15 }], [], sensors);
  const commander = createCommander({ ...board, estimate: (ship, cell, target, ammo) => ammo === "AP" ? 60 : 30 });
  const ship = view.fleet[0];
  ship.extinguish = true;
  assert.equal(commander.choose(view, 1).skill, "damage-control-party");
  ship.extinguish = false;
  ship.boost = true;
  assert.equal(commander.choose(view, 1).skill, "main-battery-reload-booster");
  ship.boost = false;
  assert.equal(commander.choose(view, 1).fire.id, "damaged");
  ship.ready = false;
  view.contacts.pop();
  assert.equal(commander.choose(view, 1).ammo, "AP");
});

test("an objective can change target priority and the referee resolves elimination", () => {
  const priority = { ...green, id: "objective" };
  const view = observe("enemy", [red, green, priority], [], sensors);
  const commander = createCommander(board, {
    ...elimination, targetValue: target => target.id === priority.id ? 2 : 1
  });
  assert.equal(commander.choose(view, 1).fire.id, priority.id);
  assert.equal(elimination.result([red, green]), null);
  assert.equal(elimination.result([red]), "enemy");
  assert.equal(elimination.result([green]), "friendly");
  assert.equal(elimination.result([{ ...green, health: 0 }]), "draw");
});

test("AP damage estimates reward a broadside without rolling combat dice", () => {
  const attacker = { ...red, shellType: "AP", alphaDamage: 60 };
  assert.ok(expectedShellDamage(attacker, green, 8, 0) > expectedShellDamage(attacker, green, 8, 90));
});
