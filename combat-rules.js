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

  // Each leg spends both distance and the turn required to enter it. Keep
  // alternative arrival bearings so the next leg can use a gentler route.
  function planCourses(ship, candidates, { distance, bearing, isClear, canEnd = () => true }) {
    const keyOf = cell => `${cell.column},${cell.row}`;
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
          if ((buckets[traveled].get(stateKey)?.remaining ?? -Infinity) >= remaining ||
              !isClear(course.cell, cell)) continue;
          const option = { cell, heading, distance: traveled, remaining: Math.max(0, remaining), path: [...course.path, key] };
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
  const FULL_RUDDER_ROUTES = [
    [[0, 1]],                            // 4
    [[1, 0], [1, 1], [0, 2]],            // 3 → 12 → 13
    [[1, 0], [0, 1], [-1, 2]],           // 3 → 4 → 14
    [[1, 0], [1, 1], [1, 2]],            // 3 → 12 → 27
    [[1, 0], [1, 1], [0, 3]],            // 3 → 12 → 28
    [[1, 0], [1, 1], [0, 2], [-1, 3]]    // 3 → 12 → 13 → 29
  ];

  function planNewOrleansRudderCourses(ship, { center, cellAt, isClear, canEnd }) {
    const origin = center(ship);
    const rotation = ((Math.round(ship.heading / 60) % 6) + 6) % 6;
    const east = center({ column: ship.column + 2, row: ship.row });
    const columnStep = (east.x - origin.x) / 2;
    const startAngle = ship.heading * Math.PI / 180;
    const departure = { x: Math.cos(startAngle), y: Math.sin(startAngle) };
    const courses = new Map();
    for (const side of [1, -1]) {
      for (const route of FULL_RUDDER_ROUTES) {
        const cells = route.map(([q, r]) => {
          if (side < 0) r = -r - q;
          for (let turn = 0; turn < rotation; turn++) [q, r] = [-r, q + r];
          const column = ship.column + q;
          const row = ship.row + r + Math.floor(column / 2) - Math.floor(ship.column / 2);
          return { column, row };
        });
        const cell = cells.at(-1);
        if (!canEnd(cell)) continue;
        const points = [origin, ...cells.map(center)];
        const curve = [{ ...origin, heading: ship.heading, distance: 0 }];
        for (let i = 1; i < points.length; i++) {
          const from = points[i - 1];
          const to = points[i];
          const tight = points.length === 2;
          const start = i === 1 ? departure : unitVector(points[i - 2], to);
          const finish = tight ? { x: -departure.x, y: -departure.y }
            : unitVector(from, points[i + 1] ?? to);
          const handle = tight ? columnStep * 1.05 : Math.hypot(to.x - from.x, to.y - from.y) / 3;
          appendRudderSegment(curve, from, to, start, finish, handle);
        }
        if (curve.every(isClear)) addRudderCourse(courses, ship, cell, curve, cellAt);
      }
    }
    return courses;
  }

  // Maximum heading sweep and minimum turning radius, in hexes, by hull size.
  const RUDDER_LIMITS = {
    1: { sweep: 240, radius: 0.5 },
    2: { sweep: 225, radius: 0.6 },
    3: { sweep: 175, radius: 0.75 },
    4: { sweep: 150, radius: 0.85 },
    5: { sweep: 125, radius: 0.95 }
  };

  function planFullRudderCourses(ship, candidates, { size, center, cellAt, isClear, canEnd }) {
    const origin = center(ship);
    const hexStep = center({ column: ship.column, row: ship.row + 1 }).y - origin.y;
    const limits = RUDDER_LIMITS[size];
    const radians = Math.PI / 180;
    const start = ship.heading * radians;
    const cos = Math.cos(start), sin = Math.sin(start);
    const courses = new Map();
    for (const cell of candidates) {
      if (!canEnd(cell)) continue;
      const end = center(cell);
      const dx = end.x - origin.x, dy = end.y - origin.y;
      const forward = dx * cos + dy * sin;
      const across = dy * cos - dx * sin;
      // A circular arc tangent to the bow sweeps twice the chord's angle off the bow.
      const sweep = 2 * Math.atan2(across, forward);
      const angle = Math.abs(sweep);
      if (angle < 1e-6 || angle > limits.sweep * radians) continue;
      const radius = Math.hypot(dx, dy) / (2 * Math.sin(angle / 2));
      const length = radius * angle;
      if (radius < limits.radius * hexStep || length > ship.movementRange * hexStep) continue;

      const steps = Math.ceil(length / 6);
      const curve = Array.from({ length: steps + 1 }, (_, step) => {
        const progress = step / steps;
        const turn = sweep * progress;
        const advance = radius * Math.sin(Math.abs(turn));
        const side = Math.sign(sweep) * radius * (1 - Math.cos(turn));
        return {
          x: origin.x + advance * cos - side * sin,
          y: origin.y + advance * sin + side * cos,
          heading: ship.heading + turn / radians,
          distance: length * progress
        };
      });
      Object.assign(curve.at(-1), end);
      if (curve.every(isClear)) addRudderCourse(courses, ship, cell, curve, cellAt);
    }
    return courses;
  }

  function addRudderCourse(courses, ship, cell, curve, cellAt) {
    const origin = `${ship.column},${ship.row}`;
    const crossed = new Set();
    for (const point of curve) {
      const { column, row } = cellAt(point);
      crossed.add(`${column},${row}`);
    }
    crossed.delete(origin);
    const { heading, distance } = curve.at(-1);
    courses.set(`${cell.column},${cell.row}`, { cell, path: [...crossed], heading, distance, curve });
  }

  function unitVector(from, to) {
    const x = to.x - from.x;
    const y = to.y - from.y;
    const length = Math.hypot(x, y);
    return { x: x / length, y: y / length };
  }

  function appendRudderSegment(curve, from, to, start, finish, handle) {
    const first = { x: from.x + start.x * handle, y: from.y + start.y * handle };
    const second = { x: to.x - finish.x * handle, y: to.y - finish.y * handle };
    const steps = Math.ceil((2 * handle + Math.hypot(second.x - first.x, second.y - first.y)) / 6);
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const s = 1 - t;
      const x = s ** 3 * from.x + 3 * s ** 2 * t * first.x + 3 * s * t ** 2 * second.x + t ** 3 * to.x;
      const y = s ** 3 * from.y + 3 * s ** 2 * t * first.y + 3 * s * t ** 2 * second.y + t ** 3 * to.y;
      const dx = s ** 2 * (first.x - from.x) + 2 * s * t * (second.x - first.x) + t ** 2 * (to.x - second.x);
      const dy = s ** 2 * (first.y - from.y) + 2 * s * t * (second.y - first.y) + t ** 2 * (to.y - second.y);
      const previous = curve.at(-1);
      const heading = previous.heading + turnAngle(previous.heading, Math.atan2(dy, dx) * 180 / Math.PI);
      curve.push({ x, y, heading, distance: previous.distance + Math.hypot(x - previous.x, y - previous.y) });
    }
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

  const api = { createCombatRules, turnAngle, courseBearing, planCourses, planFullRudderCourses, planNewOrleansRudderCourses, torpedoBearingAllowed, FIRE_ZONES, heFireChance, blocksNegativeStatus, startSalvoFires, tickFires };
  root.NAVAL_COMBAT_RULES = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
