(function (root) {
  "use strict";

  const MIN_AP_SHELL_VELOCITY = 701;
  const MAX_AP_SHELL_VELOCITY = 914;
  const DEFAULT_TARGET_SPEED_KNOTS = 29.5;
  const HE_FIRE_CHANCES = { 127: .04, 152: .018, 203: .045, 305: .09, 356: .065, 406: .09 };
  const FIRE_ZONES = ["bow", "forward middle", "aft middle", "stern"];
  const TWO_TICK_FIRE_TYPES = new Set(["BB", "CB", "BBV"]);
  const CARRIER_TYPES = new Set(["CV", "CVL", "CVE"]);

  function heFireChance(caliberMm) {
    return HE_FIRE_CHANCES[caliberMm] ?? 0;
  }

  function blocksNegativeStatus(ship, phaseIndex) {
    return Number.isInteger(phaseIndex) && ship.statusImmunityPhase === phaseIndex;
  }

  function startSalvoFires(attacker, target, salvo, { phaseIndex, activeTeam, random = Math.random }) {
    const chance = heFireChance(attacker.mainGunCaliberMm);
    if (salvo.shellType !== "HE" || !chance || target.health <= 0 || target.team === attacker.team ||
        blocksNegativeStatus(target, phaseIndex)) return [];
    const newFires = [];
    for (const shell of salvo.shells) {
      if (shell.outcome !== "penetration" && shell.outcome !== "non-penetration") continue;
      if (random() >= chance) continue;
      const zone = FIRE_ZONES[Math.floor(random() * FIRE_ZONES.length)];
      if (target.fires.some((fire) => fire.zone === zone)) continue;
      const fire = {
        zone,
        attacker: { team: attacker.team },
        nextTickPhase: phaseIndex + (target.team === activeTeam ? 2 : 1),
        ticksRemaining: TWO_TICK_FIRE_TYPES.has(target.code) ? 2 : 1,
        damage: Math.round(target.maxHealth * (CARRIER_TYPES.has(target.code) ? .05 : .09))
      };
      target.fires.push(fire);
      newFires.push(fire);
    }
    return newFires;
  }

  function tickFires(ship, { phaseIndex, activeTeam }, applyDamage) {
    if (ship.health <= 0 || ship.team !== activeTeam) return;
    for (const fire of ship.fires) {
      if (fire.nextTickPhase > phaseIndex) continue;
      fire.ticksRemaining -= 1;
      fire.nextTickPhase += 2;
      applyDamage(ship, fire.damage, fire.attacker, fire.zone);
      if (ship.health <= 0) break;
    }
    ship.fires = ship.health > 0 ? ship.fires.filter((fire) => fire.ticksRemaining > 0) : [];
  }

  function turnAngle(from, to) {
    return ((to - from) % 360 + 540) % 360 - 180;
  }

  function courseBearing(from, to) {
    // Use regular hex proportions for bearings so an exact 60° course sits
    // on the sector boundary even when the rendered map uses rounded pixels.
    const x = to.column - from.column;
    const y = to.row - from.row + ((to.column % 2) - (from.column % 2)) / 2;
    return Math.atan2(y * 2 / Math.sqrt(3), x) * 180 / Math.PI;
  }

  const keyOf = cell => `${cell.column},${cell.row}`;

  // Keep a hex trace for range and route highlights, and check the actual
  // line as well. A line on a shared edge can use either clear side.
  function traceHexLeg(from, to, length, { distance, center, cellAt, canTransit }) {
    const start = center(from);
    const end = center(to);
    const dx = end.x - start.x, dy = end.y - start.y;
    const nudge = 0.001 / Math.hypot(dx, dy);
    const cellAlongLine = (fraction, side) => cellAt({
      x: start.x + dx * fraction - dy * nudge * side,
      y: start.y + dy * fraction + dx * nudge * side
    });
    for (const side of [1, -1]) {
      const path = [];
      let previous = from;
      for (let step = 1; step <= length; step++) {
        const cell = step === length ? to : cellAlongLine(step / length, side);
        if (distance(previous, cell) !== 1 || !canTransit(cell)) break;
        path.push(cell);
        previous = cell;
      }
      if (path.length !== length) continue;
      // A long line can clip a hex between two of the range-trace samples.
      const samples = length * 32;
      for (let step = 1; length > 1 && step < samples; step++) {
        const fraction = step / samples;
        if (!canTransit(cellAlongLine(fraction, side)) && !canTransit(cellAlongLine(fraction, -side))) return null;
      }
      return path;
    }
    return null;
  }

  const markStraightLeg = (path, heading) => path.map((step, index) => ({
    ...step, heading, legEnd: index === path.length - 1
  }));

  // Each leg spends both distance and the turn required to enter it. Keep
  // alternative arrival bearings so the next leg can use a gentler route.
  function planCourses(ship, candidates, { distance, bearing, traceLeg, canEnd = () => true }) {
    const origin = { cell: ship, path: [], heading: ship.heading, remaining: ship.travelTurnAngle / 2, distance: 0 };
    const buckets = Array.from({ length: ship.movementRange + 1 }, () => new Map());
    const courses = new Map();
    buckets[0].set(keyOf(ship), origin);

    for (const bucket of buckets) {
      for (const course of bucket.values()) {
        for (const cell of candidates) {
          const length = distance(course.cell, cell);
          const traveled = course.distance + length;
          if (!length || traveled > ship.movementRange) continue;
          const heading = bearing(course.cell, cell);
          const remaining = course.remaining - Math.abs(turnAngle(course.heading, heading));
          if (remaining < -1e-6) continue;
          const key = keyOf(cell);
          const stateKey = `${key}@${heading.toFixed(6)}`;
          if ((buckets[traveled].get(stateKey)?.remaining ?? -Infinity) >= remaining) continue;
          const leg = traceLeg(course.cell, cell, length);
          if (!leg) continue;
          const path = [...course.path, ...markStraightLeg(leg, heading)];
          const option = { cell, heading, distance: traveled, remaining: Math.max(0, remaining), path };
          buckets[traveled].set(stateKey, option);
          if (!canEnd(cell)) continue;
          const previous = courses.get(key);
          if (!previous || option.remaining > previous.remaining + 1e-6 ||
              (Math.abs(option.remaining - previous.remaining) < 1e-6 && option.distance < previous.distance)) {
            courses.set(key, option);
          }
        }
      }
    }
    return courses;
  }

  // Keep the turn near the starting hex, then continue outward to the destination.
  // These are starboard waypoints in the New Orleans diagram.
  const NEW_ORLEANS_TURNS = [
    [[1, 0], [0, 1]],                   // 3 → 4
    [[1, 0], [1, 1], [0, 2]],            // 3 → 12 → 13
    [[1, 0], [0, 1], [-1, 2]],           // 3 → 4 → 14
    [[1, 0], [1, 1], [1, 2]],            // 3 → 12 → 27
    [[1, 0], [1, 1], [1, 2], [0, 3]],    // 3 → 12 → 27 → 28
    [[1, 0], [1, 1], [0, 2], [-1, 3]]    // 3 → 12 → 13 → 29
  ];

  function planNewOrleansTurns(ship, { bearing, canTransit, canEnd }) {
    const rotation = ((Math.round(ship.heading / 60) % 6) + 6) % 6;
    const courses = new Map();
    for (const side of [1, -1]) {
      for (const route of NEW_ORLEANS_TURNS) {
        if (route.length > ship.movementRange) continue;
        const cells = route.map(([q, r]) => {
          if (side < 0) r = -r - q;
          for (let turn = 0; turn < rotation; turn++) [q, r] = [-r, q + r];
          const column = ship.column + q;
          const row = ship.row + r + Math.floor(column / 2) - Math.floor(ship.column / 2);
          return { column, row };
        });
        const cell = cells.at(-1);
        if (!cells.every(canTransit) || !canEnd(cell)) continue;
        const path = cells.map((step, i) => ({ ...step, heading: bearing(cells[i - 1] ?? ship, step) }));
        courses.set(keyOf(cell), { cell, path, heading: path.at(-1).heading, distance: path.length, turned: true });
      }
    }
    return courses;
  }

  // Sweep limits by hull size. Larger hulls travel two hexes between
  // bends, giving them a wider turn.
  const TURN_SWEEP_LIMITS = { 1: 240, 2: 225, 3: 175, 4: 150, 5: 125 };

  function planTurnedCourses(ship, { size, neighbors, bearing, canTransit, canEnd }) {
    const minStraight = size >= 4 ? 2 : 1;
    const origin = keyOf(ship);
    const courses = new Map();
    const epsilon = 1e-6;
    for (const side of [1, -1]) {
      const queue = [{ cell: ship, heading: ship.heading, path: [], sweep: 0, straight: 0, turned: false }];
      for (const course of queue) {
        for (const cell of neighbors(course.cell.column, course.cell.row)) {
          if (!canTransit(cell)) continue;
          const key = keyOf(cell);
          if (key === origin || course.path.some(step => keyOf(step) === key)) continue;
          const heading = bearing(course.cell, cell);
          const turn = side * turnAngle(course.heading, heading);
          if (turn < -epsilon || turn > 60 + epsilon) continue;
          const bend = course.path.length > 0 && turn > epsilon;
          const sweep = course.sweep + Math.max(0, turn);
          if (sweep > TURN_SWEEP_LIMITS[size] + epsilon ||
              (bend && course.turned && course.straight < minStraight)) continue;
          const straight = bend ? 1 : course.straight + 1;
          const path = [...course.path, { ...cell, heading }];
          const distance = path.length;
          const turned = course.turned || bend;
          const option = { cell, heading, path, distance, sweep, straight, turned };
          if (distance < ship.movementRange) queue.push(option);
          if (!turned || !canEnd(cell)) continue;
          const previous = courses.get(key);
          if (!previous || distance < previous.distance || (distance === previous.distance && sweep < previous.sweep)) {
            courses.set(key, option);
          }
        }
      }
    }
    return courses;
  }

  const interpolatePoint = (from, to, fraction) => ({
    x: from.x + (to.x - from.x) * fraction,
    y: from.y + (to.y - from.y) * fraction
  });

  const offsetPoint = (point, heading, distance) => {
    const radians = heading * Math.PI / 180;
    return { x: point.x + Math.cos(radians) * distance, y: point.y + Math.sin(radians) * distance };
  };

  const pointBearing = (from, to) => Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
  const pointDistance = (from, to) => Math.hypot(to.x - from.x, to.y - from.y);

  function appendTravelFrame(frames, point, heading) {
    const previous = frames.at(-1);
    frames.push({
      ...point,
      heading: previous.heading + turnAngle(previous.heading, heading),
      distance: previous.distance + pointDistance(previous, point)
    });
  }

  function appendTravelCurve(frames, from, first, second, to) {
    const steps = Math.ceil((pointDistance(from, first) + pointDistance(first, second) + pointDistance(second, to)) / 4);
    for (let step = 1; step <= steps; step++) {
      const fraction = step / steps;
      const a = interpolatePoint(from, first, fraction);
      const b = interpolatePoint(first, second, fraction);
      const c = interpolatePoint(second, to, fraction);
      const tangentFrom = interpolatePoint(a, b, fraction);
      const tangentTo = interpolatePoint(b, c, fraction);
      appendTravelFrame(frames, interpolatePoint(tangentFrom, tangentTo, fraction), pointBearing(tangentFrom, tangentTo));
    }
  }

  function buildTravelFrames(centers, departureHeading, arrivalHeading, hexStep = Infinity) {
    // Bound each rounded bend to its waypoint hex, even when a straight
    // leg spans several hexes.
    const legs = centers.slice(1).map((to, index) => {
      const from = centers[index];
      const length = pointDistance(from, to);
      const cut = 0.42 * Math.min(length, hexStep);
      const trim = cut / length;
      return {
        heading: pointBearing(from, to),
        nearStart: interpolatePoint(from, to, trim),
        nearEnd: interpolatePoint(to, from, trim),
        handle: cut / 3
      };
    });
    const start = centers[0];
    const finish = centers.at(-1);
    const firstLeg = legs[0];
    const lastLeg = legs.at(-1);
    const frames = [{ ...start, heading: departureHeading, distance: 0 }];
    const differs = (a, b) => Math.abs(turnAngle(a, b)) > 1e-6;

    if (differs(departureHeading, firstLeg.heading)) {
      appendTravelCurve(frames, start,
        offsetPoint(start, departureHeading, firstLeg.handle),
        offsetPoint(firstLeg.nearStart, firstLeg.heading, -firstLeg.handle), firstLeg.nearStart);
    }

    for (let index = 1; index < legs.length; index++) {
      const incoming = legs[index - 1];
      const outgoing = legs[index];
      const corner = centers[index];
      const turn = turnAngle(incoming.heading, outgoing.heading);
      if (Math.abs(turn) > 1e-6) {
        // A circular fillet keeps the heading change even through a sharp bend.
        const handleRatio = (2 / 3) * (1 - Math.tan(turn * Math.PI / 720) ** 2);
        appendTravelFrame(frames, incoming.nearEnd, incoming.heading);
        appendTravelCurve(frames, incoming.nearEnd,
          interpolatePoint(incoming.nearEnd, corner, handleRatio),
          interpolatePoint(outgoing.nearStart, corner, handleRatio), outgoing.nearStart);
      } else {
        appendTravelFrame(frames, corner, incoming.heading);
      }
    }

    if (differs(lastLeg.heading, arrivalHeading)) {
      appendTravelFrame(frames, lastLeg.nearEnd, lastLeg.heading);
      appendTravelCurve(frames, lastLeg.nearEnd,
        offsetPoint(lastLeg.nearEnd, lastLeg.heading, lastLeg.handle),
        offsetPoint(finish, arrivalHeading, -lastLeg.handle), finish);
    } else {
      appendTravelFrame(frames, finish, arrivalHeading);
    }
    return frames;
  }

  function torpedoBearingAllowed(code, heading, bearing) {
    const angle = Math.abs(turnAngle(heading, bearing));
    return code === "SS" || code === "SSV" ? angle <= 45 : angle >= 45 && angle <= 135;
  }

  function createCombatRules(unitTypes) {
    const typeByCode = new Map(unitTypes.map((type) => [type.code, type]));
    const sizeOf = (code) => typeByCode.get(code)?.size ?? 3;

    function hexDistance(first, second) {
      const firstR = first.row - Math.floor(first.column / 2);
      const secondR = second.row - Math.floor(second.column / 2);
      const dq = first.column - second.column;
      const dr = firstR - secondR;
      return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
    }

    function isDetected(ship, units) {
      return ship.health > 0 && units.some((other) => other.health > 0 && other.team !== ship.team &&
        hexDistance(ship, other) <= ship.concealmentRange);
    }

    function applyHullDamage(target, amount, attacker) {
      if (!target || !attacker || target.team === attacker.team || target.health <= 0 || amount <= 0) return 0;
      const damage = Math.min(target.health, amount);
      target.health -= damage;
      return damage;
    }

    function northCarolinaMissChance(attacker, target, distance) {
      const concealment = attacker.concealmentRange;
      const maximum = attacker.gunRange;
      const targetSizeAdjustment = 0.02 * (3 - sizeOf(target.code));
      const closeMissChance = Math.min(0.33, Math.max(0.08,
        0.18 + 0.11 * Math.min(distance / Math.max(1, concealment), 1) + targetSizeAdjustment));
      if (distance <= concealment || maximum <= concealment) return closeMissChance;
      const missAtConcealment = Math.min(0.33, Math.max(0.08, 0.29 + targetSizeAdjustment));
      const longRangeProgress = Math.min(1, (distance - concealment) / (maximum - concealment));
      return missAtConcealment + (0.72 - missAtConcealment) * longRangeProgress;
    }

    function shellVelocityMissAdjustment(attacker) {
      const velocity = attacker.shellType === "HE" ? attacker.heShellVelocity : attacker.apShellVelocity;
      if (velocity == null) return 0;
      const velocityProgress = Math.max(0, Math.min(1,
        (velocity - MIN_AP_SHELL_VELOCITY) / (MAX_AP_SHELL_VELOCITY - MIN_AP_SHELL_VELOCITY)));
      return -0.10 * velocityProgress;
    }

    function targetSpeedMissAdjustment(target) {
      if (target.speedKnots == null) return 0;
      // Keep the speed adjustment bounded when skills raise speed beyond its ordinary range.
      const speedOffset = target.speedKnots - DEFAULT_TARGET_SPEED_KNOTS;
      return 0.10 * speedOffset / (9 + Math.abs(speedOffset));
    }

    function calculateMissChance(attacker, target, distance, sternQuarter = 0) {
      const rangeMissChance = attacker.accuracyProfile === "north-carolina"
        ? northCarolinaMissChance(attacker, target, distance)
        : Math.min(0.4, Math.max(0.12, 0.17 + 0.18 * distance / attacker.gunRange - 0.02 * (sizeOf(target.code) - 3)));
      let chance = rangeMissChance + 0.09 * sternQuarter +
        shellVelocityMissAdjustment(attacker) + targetSpeedMissAdjustment(target);
      if (attacker.accuracyProfile === "north-carolina") {
        if (distance <= attacker.concealmentRange) chance = Math.min(chance, 0.33);
        if (distance >= attacker.gunRange) chance = Math.max(chance, 0.67);
      }
      return Math.max(0.05, Math.min(0.90, chance));
    }

    function shellChances(attacker, target, distance, incomingBearing) {
      const relativeAngle = ((incomingBearing - target.heading) % 360 + 540) % 360 - 180;
      const aspectRadians = Math.abs(relativeAngle) * Math.PI / 180;
      const broadside = Math.sin(aspectRadians) ** 2;
      const bowQuarter = Math.max(0, Math.sin(2 * aspectRadians));
      const sternQuarter = Math.max(0, -Math.sin(2 * aspectRadians));
      const sizeAdvantage = Math.max(0, sizeOf(attacker.code) - sizeOf(target.code));
      const sizeDisadvantage = Math.max(0, sizeOf(target.code) - sizeOf(attacker.code));
      const angleFromEnd = Math.min(Math.abs(relativeAngle), 180 - Math.abs(relativeAngle));
      const missChance = calculateMissChance(attacker, target, distance, sternQuarter);

      const ricochetChance = broadside >= 0.98 ? 0 : Math.min(0.55,
        Math.max(0.03, 0.32 - 0.075 * sizeAdvantage) * (1 - broadside) +
        0.13 * bowQuarter * Math.max(0.35, 1 - 0.18 * sizeAdvantage));
      const nonPenChance = Math.min(0.26, 0.08 + 0.1 * (1 - broadside) + 0.025 * sizeDisadvantage);
      const closeRangeProgress = Math.max(0, (attacker.concealmentRange / 2 - distance) / Math.max(1, attacker.concealmentRange / 2));
      const minimumCitadelAngle = sizeAdvantage > 0 ? 45 : 65;
      const citadelExposure = angleFromEnd < minimumCitadelAngle ? 0 :
        0.08 + 0.92 * (angleFromEnd - minimumCitadelAngle) / (90 - minimumCitadelAngle);
      const citadelChance = typeByCode.get(target.code)?.noCitadel ? 0 : citadelExposure * (
        0.14 * broadside + 0.025 * sizeAdvantage * (1 - broadside) +
        closeRangeProgress * (0.1 * broadside + 0.025 * sizeAdvantage * (1 - broadside)));
      const destroyerTarget = target.code === "DD" || target.code === "DE";
      const overPenThreshold = attacker.gunRange * 2 / 3;
      const closeOverPenProgress = Math.max(0, (overPenThreshold - distance) / Math.max(1, overPenThreshold));
      const overPenChance = Math.min(0.75, 0.15 + 0.04 * sizeAdvantage +
        (destroyerTarget && attacker.mainGunCaliberMm >= 203 ? 0.5 * closeOverPenProgress : 0));
      const heNonPenChance = destroyerTarget ? 0 : Math.min(0.78,
        0.26 + 0.24 * (1 - broadside) + 0.06 * sizeDisadvantage);
      return { relativeAngle, missChance, heNonPenChance, ricochetChance, nonPenChance, citadelChance, overPenChance };
    }

    function expectedShellDamage(attacker, target, distance, incomingBearing) {
      const chances = shellChances(attacker, target, distance, incomingBearing);
      const hit = 1 - chances.missChance;
      if (attacker.shellType === "HE") {
        return hit * (1 - chances.heNonPenChance) * Math.round(attacker.heAlphaDamage / 3);
      }
      const effective = Math.max(0, 1 - chances.ricochetChance - chances.nonPenChance);
      const citadel = Math.min(effective, chances.citadelChance);
      const overPen = Math.min(effective - citadel, chances.overPenChance);
      return hit * (citadel * attacker.alphaDamage + overPen * Math.round(attacker.alphaDamage * 0.1) +
        (effective - citadel - overPen) * Math.round(attacker.alphaDamage / 3));
    }

    function resolveSalvo(attacker, target, { distance, incomingBearing, shellCount = attacker.shellCount, random = Math.random }) {
      const { relativeAngle, missChance, heNonPenChance, ricochetChance, nonPenChance, citadelChance, overPenChance } =
        shellChances(attacker, target, distance, incomingBearing);
      const shellType = attacker.shellType;
      const shells = Array.from({ length: shellCount }, () => {
        if (random() < missChance) return { outcome: "miss", damage: 0 };
        const roll = random();
        if (shellType === "HE") return roll < heNonPenChance
          ? { outcome: "non-penetration", damage: 0 }
          : { outcome: "penetration", damage: Math.round(attacker.heAlphaDamage / 3) };
        if (roll < ricochetChance) return { outcome: "ricochet", damage: 0 };
        if (roll < ricochetChance + nonPenChance) return { outcome: "non-penetration", damage: 0 };
        if (roll < ricochetChance + nonPenChance + citadelChance) return { outcome: "citadel", damage: attacker.alphaDamage };
        if (roll < ricochetChance + nonPenChance + citadelChance + overPenChance) return { outcome: "overpenetration", damage: Math.round(attacker.alphaDamage * 0.1) };
        return { outcome: "penetration", damage: Math.round(attacker.alphaDamage / 3) };
      });
      return { shellType, targetId: target.id, impactAngle: relativeAngle, shells,
        totalDamage: shells.reduce((sum, shell) => sum + shell.damage, 0), damageDealt: 0 };
    }

    return { MIN_AP_SHELL_VELOCITY, hexDistance, isDetected, applyHullDamage, calculateMissChance, expectedShellDamage, resolveSalvo };
  }

  const api = { createCombatRules, turnAngle, courseBearing, traceHexLeg, markStraightLeg, planCourses, planTurnedCourses, planNewOrleansTurns,
    buildTravelFrames, torpedoBearingAllowed, FIRE_ZONES, heFireChance, blocksNegativeStatus, startSalvoFires, tickFires };
  root.NAVAL_COMBAT_RULES = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
