const test = require("node:test");
const assert = require("node:assert/strict");
const { createCombatRules, traceHexLeg, planCourses, planTurnedCourses, planNewOrleansTurns, buildTravelFrames,
  torpedoBearingAllowed, turnAngle, courseBearing } = require("../combat-rules.js");
const { createGeometry } = require("../torpedo-rules.js");
const { hexDistance } = createCombatRules([]);
const bearing = courseBearing;
const geometry = createGeometry();
const keyOf = cell => `${cell.column},${cell.row}`;
const traceLeg = (from, to, length, canTransit = () => true) =>
  traceHexLeg(from, to, length, { ...geometry, distance: hexDistance, canTransit });

function neighbors(column, row) {
  const lower = column % 2 ? row + 1 : row;
  return [
    { column, row: row - 1 }, { column, row: row + 1 },
    { column: column - 1, row: lower - 1 }, { column: column - 1, row: lower },
    { column: column + 1, row: lower - 1 }, { column: column + 1, row: lower }
  ];
}

function assertHexChain(ship, course) {
  assert.equal(course.distance, course.path.length);
  assert.ok(course.path.length <= ship.movementRange);
  assert.equal(keyOf(course.path.at(-1)), keyOf(course.cell));
  assert.equal(course.path.at(-1).heading, course.heading);
  for (const [index, step] of course.path.entries()) {
    assert.equal(hexDistance(course.path[index - 1] ?? ship, step), 1);
  }
}

test("a forward move fits the allowance but moving astern cannot rotate the hull", () => {
  const ship = { column: 8, row: 8, heading: 0, movementRange: 4, travelTurnAngle: 70 };
  const courses = planCourses(ship, [{ column: 11, row: 8 }, { column: 5, row: 8 }], {
    distance: hexDistance, bearing, traceLeg
  });
  assert.equal(courses.has("5,8"), false);
  assertHexChain(ship, courses.get("11,8"));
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
    traceLeg: (from, to, length) => from === ship && to === finish ? null : traceLeg(from, to, length)
  };
  const course = planCourses(ship, [waypoint, finish], options).get("11,8");
  assertHexChain(ship, course);
  assert.deepEqual(course.path.slice(-2).map(keyOf), ["10,8", "11,8"]);
  assert.deepEqual(course.path.filter(step => step.legEnd).map(keyOf), ["10,8", "11,8"]);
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
    traceLeg: (from, to, length) => from === ship && to === finish ? null : traceLeg(from, to, length)
  });
  assert.equal(courses.has("10,8"), false);
  assert.deepEqual(courses.get("11,8").path.slice(-2).map(keyOf), ["10,8", "11,8"]);
});

test("a destroyer can move its full range along the exact 60° departure boundary", () => {
  const ship = { column: 17, row: 24, heading: 0, movementRange: 6, travelTurnAngle: 120 };
  const destination = { column: 20, row: 20 };
  const courses = planCourses(ship, [destination], { distance: hexDistance, bearing, traceLeg });
  const course = courses.get("20,20");
  assert.equal(course.distance, 6);
  assertHexChain(ship, course);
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
  const courses = planCourses(ship, candidates, { distance: hexDistance, bearing, traceLeg });
  assert.deepEqual([...courses.keys()], ["17,18", "17,30"]);
  assert.equal(courses.get("17,18").heading, -90);
  assert.equal(courses.get("17,30").heading, 90);
});

test("a straight leg can sail along a shared edge without visiting either adjacent center", () => {
  const from = { column: 18, row: 22, heading: 0, movementRange: 2, travelTurnAngle: 90 };
  const to = { column: 20, row: 22 };
  const path = traceLeg(from, to, 2, cell => keyOf(cell) !== "19,22");
  assert.deepEqual(path.map(keyOf), ["19,21", "20,22"]);
  const otherSide = traceLeg(from, to, 2, cell => keyOf(cell) !== "19,21");
  assert.deepEqual(otherSide.map(keyOf), ["19,22", "20,22"]);
  assert.equal(traceLeg(from, to, 2, cell => cell.column !== 19), null);

  const course = planCourses(from, [to], { distance: hexDistance, bearing, traceLeg }).get("20,22");
  assert.equal(course.distance, 2);
  const waypoints = course.path.filter(step => step.legEnd);
  assert.deepEqual(waypoints.map(keyOf), ["20,22"]);
  const frames = buildTravelFrames([from, ...waypoints].map(geometry.center), from.heading, course.heading);
  assert.deepEqual(frames.map(({ x, y }) => ({ x, y })), [geometry.center(from), geometry.center(to)]);
});

test("a straight leg is blocked by a hex clipped between range samples", () => {
  const from = { column: 18, row: 22 };
  const to = { column: 12, row: 20 };
  assert.ok(traceLeg(from, to, 6));
  assert.equal(traceLeg(from, to, 6, cell => keyOf(cell) !== "15,20"), null);
});

test("New Orleans reaches all twelve diagram destinations through their mirrored hex chains", () => {
  const ship = { column: 18, row: 22, heading: 0, movementRange: 5 };
  const courses = planNewOrleansTurns(ship, { bearing, canTransit: () => true, canEnd: () => true });
  const pairs = [
    ["18,23", "18,21"], ["18,24", "18,20"], ["17,23", "17,20"],
    ["19,24", "19,19"], ["18,25", "18,19"], ["17,24", "17,19"]
  ];
  assert.deepEqual([...courses.keys()].sort(), pairs.flat().sort());
  assert.deepEqual(courses.get("17,23").path.map(keyOf), ["19,22", "18,23", "17,23"]);
  assert.deepEqual(courses.get("19,24").path.map(keyOf), ["19,22", "19,23", "19,24"]);
  assert.deepEqual(courses.get("18,25").path.map(keyOf), ["19,22", "19,23", "19,24", "18,25"]);
  assert.deepEqual(courses.get("17,24").path.map(keyOf), ["19,22", "19,23", "18,24", "17,24"]);
  assert.deepEqual(courses.get("18,23").path.map(keyOf), ["19,22", "18,23"]);
  const origin = geometry.center(ship);
  for (const [below, above] of pairs) {
    const right = courses.get(below);
    const left = courses.get(above);
    assert.ok(Math.abs(right.heading + left.heading) < 1e-8);
    assert.equal(right.distance, left.distance);
    assertHexChain(ship, right);
    assertHexChain(ship, left);
    for (const [index, step] of right.path.entries()) {
      const point = geometry.center(step);
      const mirror = geometry.center(left.path[index]);
      assert.ok(point.x - origin.x < 112);
      assert.equal(point.x, mirror.x);
      assert.equal(point.y + mirror.y, 2 * origin.y);
    }
  }
});

test("the New Orleans routes rotate with the bow and cannot cross a blocked hex", () => {
  const ship = { column: 18, row: 22, heading: 180, movementRange: 5 };
  const options = { bearing, canTransit: () => true, canEnd: () => true };
  const courses = planNewOrleansTurns(ship, options);
  const shortTurn = courses.get("18,21");
  assert.deepEqual(shortTurn.path.map(keyOf), ["17,21", "18,21"]);
  options.canTransit = cell => keyOf(cell) !== "17,21";
  const blocked = planNewOrleansTurns(ship, options);
  assert.equal(blocked.has("18,21"), false);
  assert.equal(blocked.has("18,23"), true);
});

test("Fletcher gets a range of turned travel destinations on both sides within six hex steps", () => {
  const ship = { column: 17, row: 24, heading: 0, movementRange: 6 };
  const turns = planTurnedCourses(ship, { size: 2, neighbors, bearing, canTransit: () => true, canEnd: () => true });
  const astern = [...turns.values()].filter(course => course.cell.column < ship.column);
  assert(astern.filter(course => course.cell.row < ship.row).length >= 6);
  assert(astern.filter(course => course.cell.row > ship.row).length >= 6);
  for (const course of turns.values()) {
    assertHexChain(ship, course);
    assert.equal(course.path[0].column, ship.column + 1);
    for (const [index, step] of course.path.entries()) {
      const before = course.path[index - 1]?.heading ?? ship.heading;
      assert.ok(Math.abs(turnAngle(before, step.heading)) <= 60 + 1e-6);
    }
  }
});

test("battleships need more room to turn and spend one movement point per hex", () => {
  const ship = { column: 18, row: 22, heading: 0, movementRange: 3 };
  const plot = size => planTurnedCourses(ship, { size, neighbors, bearing, canTransit: () => true, canEnd: () => true });
  assert(plot(2).has("18,24"));
  const battleship = plot(5);
  assert.equal(battleship.has("18,24"), false);
  assertHexChain(ship, battleship.get("19,23"));
  const course = battleship.get("20,24");
  assertHexChain(ship, course);
  assert.deepEqual(course.path.map(keyOf), ["19,22", "20,23", "20,24"]);
  ship.movementRange = 2;
  assert.equal(plot(5).has("20,24"), false);
});

test("turned travel allows friendly transit and rejects an occupied destination or hostile transit", () => {
  const ship = { column: 18, row: 22, heading: 0, movementRange: 3 };
  const occupied = new Set(["19,22", "19,23"]);
  const options = { size: 2, neighbors, bearing, canEnd: cell => !occupied.has(keyOf(cell)), canTransit: () => true };
  const courses = planTurnedCourses(ship, options);
  assert.equal(courses.has("19,23"), false);
  assert.deepEqual(courses.get("18,24").path.map(keyOf), ["19,22", "19,23", "18,24"]);
  options.canTransit = cell => keyOf(cell) !== "19,22";
  assert.equal(planTurnedCourses(ship, options).has("18,24"), false);
});

test("the ship holds its heading on the straight part of an animated route", () => {
  const centers = [{ x: 0, y: 0 }, { x: 112, y: 0 }, { x: 224, y: 0 }];
  const frames = buildTravelFrames(centers, -30, 30);
  assert.equal(frames[0].heading, -30);
  assert.ok(Math.abs(frames.at(-1).heading - 30) < 1e-6);
  const straight = frames.filter(point => point.x >= 46 && point.x <= 178);
  assert.ok(straight.length >= 3);
  for (const point of straight) {
    assert.equal(point.y, 0);
    assert.ok(Math.abs(point.heading) < 1e-6);
  }
});

test("long straight legs round the corner only inside the waypoint hex", () => {
  const frames = buildTravelFrames([{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 400 }], 0, 90, 112);
  const curve = frames.filter(point => point.x < 400 && point.y > 0);
  assert.ok(curve.length > 1);
  assert.ok(curve.every(point => point.x > 352 && point.y < 48));
});

test("rounded turns follow the planned hex chain with the bow aligned to the path", () => {
  // The two-step New Orleans route has a particularly sharp bend.
  const cells = [{ column: 18, row: 22 }, { column: 19, row: 22 }, { column: 18, row: 23 }];
  const centers = cells.map(geometry.center);
  const frames = buildTravelFrames(centers, 0, 150);
  assert.deepEqual({ x: frames[0].x, y: frames[0].y }, centers[0]);
  assert.deepEqual({ x: frames.at(-1).x, y: frames.at(-1).y }, centers.at(-1));
  assert.ok(frames.length > centers.length);

  const visited = [keyOf(cells[0])];
  for (let index = 1; index < frames.length; index++) {
    const before = frames[index - 1], after = frames[index];
    assert.ok(after.distance > before.distance);
    const course = Math.atan2(after.y - before.y, after.x - before.x) * 180 / Math.PI;
    const change = turnAngle(before.heading, after.heading);
    assert.ok(Math.abs(turnAngle(before.heading + change / 2, course)) < 1);
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
      const position = geometry.interpolate(before, after, fraction);
      const key = keyOf(geometry.cellAt(position));
      if (key !== visited.at(-1)) visited.push(key);
    }
  }
  assert.deepEqual(visited, cells.map(keyOf));
});
