const test = require("node:test");
const assert = require("node:assert/strict");
const { createCombatRules, planCourses, planFullRudderCourses, planNewOrleansRudderCourses,
  torpedoBearingAllowed, turnAngle, courseBearing } = require("../combat-rules.js");
const { createGeometry } = require("../torpedo-rules.js");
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

test("a friendly-occupied hex can be a waypoint without becoming a destination", () => {
  const ship = { column: 8, row: 8, heading: 0, movementRange: 4, travelTurnAngle: 70 };
  const ally = { column: 10, row: 8 };
  const finish = { column: 11, row: 8 };
  const courses = planCourses(ship, [ally, finish], {
    distance: hexDistance, bearing, canEnd: cell => cell !== ally,
    isClear: (from, to) => !(from === ship && to === finish)
  });
  assert.equal(courses.has("10,8"), false);
  assert.deepEqual(courses.get("11,8").path, ["10,8", "11,8"]);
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

test("New Orleans has all twelve diagram destinations and follows their curved routes", () => {
  const ship = { column: 18, row: 22, heading: 0 };
  const geometry = createGeometry();
  const courses = planNewOrleansRudderCourses(ship, { ...geometry, isClear: () => true, canEnd: () => true });
  const pairs = [
    ["18,23", "18,21"], ["18,24", "18,20"], ["17,23", "17,20"],
    ["19,24", "19,19"], ["18,25", "18,19"], ["17,24", "17,19"]
  ];
  assert.deepEqual([...courses.keys()].sort(), pairs.flat().sort());
  assert.deepEqual(courses.get("17,23").path, ["19,22", "18,23", "17,23"]);
  assert.deepEqual(courses.get("19,24").path, ["19,22", "19,23", "19,24"]);
  assert.deepEqual(courses.get("18,25").path, ["19,22", "19,23", "19,24", "18,25"]);
  assert.deepEqual(courses.get("17,24").path, ["19,22", "19,23", "18,24", "17,24"]);
  assert.deepEqual(courses.get("18,23").path, ["19,22", "18,23"]);
  assert.equal(courses.get("18,23").heading, 180);
  const origin = geometry.center(ship);
  for (const [below, above] of pairs) {
    const right = courses.get(below);
    const left = courses.get(above);
    assert.ok(Math.abs(right.heading + left.heading) < 1e-8);
    assert.ok(Math.abs(right.distance - left.distance) < 1e-8);
    for (const [index, point] of right.curve.entries()) {
      assert.ok(point.x - origin.x < 112);
      assert.ok(Math.abs(point.x - left.curve[index].x) < 1e-8);
      assert.ok(Math.abs(point.y + left.curve[index].y - 2 * origin.y) < 1e-8);
      if (!index) continue;
      const previous = right.curve[index - 1];
      assert.ok(point.distance > previous.distance);
      assert.ok(Math.abs(point.heading - previous.heading) < 12);
    }
  }
});

test("a full-rudder turn rotates with the bow and rejects a blocked intermediate hex", () => {
  const geometry = createGeometry();
  const ship = { column: 18, row: 22, heading: 180 };
  const options = { ...geometry, isClear: () => true, canEnd: () => true };
  const courses = planNewOrleansRudderCourses(ship, options);
  const shortTurn = courses.get("18,21");
  assert.deepEqual(shortTurn.path, ["17,21", "18,21"]);
  assert.equal(shortTurn.curve[0].heading, 180);
  assert.equal(shortTurn.heading, 360);
  options.isClear = point => {
    const { column, row } = geometry.cellAt(point);
    return column !== 17 || row !== 21;
  };
  const blocked = planNewOrleansRudderCourses(ship, options);
  assert.equal(blocked.has("18,21"), false);
  assert.equal(blocked.has("18,23"), true);
});

test("fleet rudder arcs travel forward from the current heading and spend movement along the whole curve", () => {
  const geometry = createGeometry();
  const ship = { column: 18, row: 22, heading: 0, movementRange: 3 };
  const beam = { column: 18, row: 23 };
  const wideTurn = { column: 19, row: 23 };
  const plot = (size, cell) => planFullRudderCourses(ship, [cell], {
    ...geometry, size, isClear: () => true, canEnd: () => true
  }).get(`${cell.column},${cell.row}`);

  assert.equal(plot(5, beam), undefined);
  const battleship = plot(5, wideTurn);
  assert(battleship);
  assert(battleship.distance > Math.hypot(96, 168));
  assert(battleship.distance <= 3 * 112);
  assert.equal(battleship.curve[0].heading, 0);
  assert.deepEqual(geometry.cellAt(battleship.curve.at(-1)), wideTurn);
  assert(battleship.curve[1].x > battleship.curve[0].x);
  assert(battleship.curve.every((point, index, points) =>
    index === 0 || (point.heading > points[index - 1].heading && point.distance > points[index - 1].distance)));
  ship.movementRange = 2;
  assert.equal(plot(5, wideTurn), undefined);
  assert.equal(plot(1, beam).heading, 180);
});

test("fleet rudder arcs can cross a friendly hex and reject an occupied end or blocked transit", () => {
  const geometry = createGeometry();
  const ship = { column: 18, row: 22, heading: 0, movementRange: 5 };
  const end = { column: 18, row: 24 };
  const occupied = { column: 19, row: 22 };
  const cellKey = cell => `${cell.column},${cell.row}`;
  const key = cellKey(occupied);
  const options = { ...geometry, size: 2, canEnd: cell => cellKey(cell) !== key, isClear: () => true };
  const courses = planFullRudderCourses(ship, [end, occupied], options);
  assert.equal(courses.has(key), false);
  assert(courses.get(cellKey(end)).path.includes(key));
  options.isClear = point => cellKey(geometry.cellAt(point)) !== key;
  assert.equal(planFullRudderCourses(ship, [end], options).size, 0);
});
