const test = require("node:test");
const assert = require("node:assert/strict");
const { createCombatRules, planCourses, torpedoBearingAllowed, turnAngle, courseBearing } = require("../combat-rules.js");
const { hexDistance } = createCombatRules([]);
const bearing = courseBearing;

test("a forward move fits the allowance but moving astern cannot rotate the hull", () => {
  const ship = { column: 8, row: 8, heading: 0, movementRange: 4, travelTurnAngle: 70 };
  const courses = planCourses(ship, [{ column: 11, row: 8 }, { column: 5, row: 8 }], {
    distance: hexDistance, bearing, isClear: () => true
  });
  assert.equal(courses.has("5,8"), false);
  assert.deepEqual(courses.get("11,8").path, ["11,8"]);
  assert.equal(courses.get("11,8").distance, 3);
  assert.ok(Math.abs(courses.get("11,8").remaining - (35 - bearing(ship, { column: 11, row: 8 }))) < 1e-6);
});

test("a detour uses the sum of its turns within the movement allowance", () => {
  const ship = { column: 8, row: 8, heading: 0, movementRange: 4, travelTurnAngle: 70 };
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
  assert.ok(Math.abs(course.remaining - 5) < 1e-6);
  ship.travelTurnAngle = 58;
  assert.equal(planCourses(ship, [waypoint, finish], options).has("11,8"), false);
});

test("a destroyer can move its full range along the exact 60° departure boundary", () => {
  const ship = { column: 17, row: 24, heading: 0, movementRange: 6, travelTurnAngle: 120 };
  const destination = { column: 20, row: 20 };
  const courses = planCourses(ship, [destination], { distance: hexDistance, bearing, isClear: () => true });
  const course = courses.get("20,20");
  assert.equal(course.distance, 6);
  assert.ok(Math.abs(course.heading + 60) < 1e-6);
  assert.ok(course.remaining < 1e-6);
});

test("torpedo arcs wrap at north and depend on the launch mount", () => {
  assert.equal(turnAngle(350, 10), 20);
  assert.equal(torpedoBearingAllowed("DD", 350, 80), true);
  assert.equal(torpedoBearingAllowed("DD", 350, 260), true);
  assert.equal(torpedoBearingAllowed("DD", 350, 10), false);
  assert.equal(torpedoBearingAllowed("SS", 350, 10), true);
  assert.equal(torpedoBearingAllowed("SSV", 350, 80), false);
});

test("a 180° travel sector includes both beam courses and excludes courses astern", () => {
  const ship = { column: 17, row: 24, heading: 0, movementRange: 6, travelTurnAngle: 180, arrivalTurnLimit: 60 };
  const candidates = [{ column: 17, row: 18 }, { column: 17, row: 30 }, { column: 16, row: 24 }];
  const courses = planCourses(ship, candidates, { distance: hexDistance, bearing, isClear: () => true });
  assert.deepEqual([...courses.keys()], ["17,18", "17,30"]);
  assert.equal(courses.get("17,18").heading, -90);
  assert.equal(courses.get("17,30").heading, 90);
});
