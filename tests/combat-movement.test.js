const test = require("node:test");
const assert = require("node:assert/strict");
const { createCombatRules, planCourses, torpedoBearingAllowed, turnAngle } = require("../combat-rules.js");
const { createGeometry } = require("../torpedo-rules.js");
const { hexDistance } = createCombatRules([]);
const { center } = createGeometry();
function bearing(from, to) {
  const a = center(from), b = center(to);
  return Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
}

test("a forward move fits the allowance but moving astern cannot rotate the hull", () => {
  const ship = { column: 8, row: 8, heading: 0, movementRange: 4, turnLimit: 35 };
  const courses = planCourses(ship, [{ column: 11, row: 8 }, { column: 5, row: 8 }], {
    distance: hexDistance, bearing, isClear: () => true
  });
  assert.equal(courses.has("5,8"), false);
  assert.deepEqual(courses.get("11,8").path, ["11,8"]);
  assert.equal(courses.get("11,8").distance, 3);
  assert.ok(Math.abs(courses.get("11,8").remaining - (35 - bearing(ship, { column: 11, row: 8 }))) < 1e-6);
});

test("a detour uses the sum of its turns and leaves only the unused heading allowance", () => {
  const ship = { column: 8, row: 8, heading: 0, movementRange: 4, turnLimit: 35 };
  const waypoint = { column: 10, row: 8 };
  const finish = { column: 11, row: 8 };
  const options = {
    distance: hexDistance,
    bearing,
    isClear: (from, to) => !(from === ship && to === finish)
  };
  const course = planCourses(ship, [waypoint, finish], options).get("11,8");
  assert.deepEqual(course.path, ["10,8", "11,8"]);
  assert.equal(course.distance, 3);
  assert.ok(course.remaining > 4 && course.remaining < 5);
  ship.turnLimit = 30;
  assert.equal(planCourses(ship, [waypoint, finish], options).has("11,8"), false);
});

test("torpedo arcs wrap at north and depend on the launch mount", () => {
  assert.equal(turnAngle(350, 10), 20);
  assert.equal(torpedoBearingAllowed("DD", 350, 80), true);
  assert.equal(torpedoBearingAllowed("DD", 350, 260), true);
  assert.equal(torpedoBearingAllowed("DD", 350, 10), false);
  assert.equal(torpedoBearingAllowed("SS", 350, 10), true);
  assert.equal(torpedoBearingAllowed("SSV", 350, 80), false);
});
