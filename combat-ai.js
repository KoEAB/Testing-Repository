(function (root) {
  "use strict";

  // Only the referee evaluates the result against the complete board. Planning
  // hooks receive the same limited information as the rest of the opponent.
  const elimination = {
    result(ships) {
      const alive = new Set(ships.filter(ship => ship.health > 0).map(ship => ship.team));
      if (alive.size > 1) return null;
      return alive.values().next().value || "draw";
    },
    targetValue(target) {
      return 1 + (1 - target.health / target.maxHealth) * 0.7;
    },
    positionValue() { return 0; }
  };

  function observe(team, ships, projectiles, sensors) {
    const contacts = [], fleet = [], sunk = [], threats = [];
    for (const ship of ships) {
      if (ship.team === team) {
        if (ship.health > 0) {
          // Never copy lastSalvo, damage sources or other references to the world.
          const { id, label, code, column, row, heading, health, maxHealth, movementRange, travelTurnAngle, arrivalTurnLimit,
            gunRange, shellCount, shellType, alphaDamage, heAlphaDamage, mainGunCaliberMm,
            apShellVelocity, heShellVelocity, accuracyProfile, concealmentRange,
            torpedoRange, torpedoCount, torpedoTravelN, moved } = ship;
          fleet.push({ id, label, code, column, row, heading, health, maxHealth, movementRange, travelTurnAngle, arrivalTurnLimit,
            gunRange, shellCount, shellType, alphaDamage, heAlphaDamage, mainGunCaliberMm,
            apShellVelocity, heShellVelocity, accuracyProfile, concealmentRange,
            torpedoRange, torpedoCount, torpedoTravelN, moved, team,
            ...sensors.readiness(ship) });
        }
        continue;
      }
      if (!sensors.visible(ship, team)) continue;
      if (ship.health <= 0) {
        sunk.push(ship.id);
        continue;
      }
      const { id, code, column, row, heading, health, maxHealth, gunRange, concealmentRange } = ship;
      contacts.push({ id, code, column, row, heading, health, maxHealth, gunRange,
        concealmentRange, fires: ship.fires.length, team: ship.team, torpedoRange: sensors.torpedoRange(ship) });
    }
    for (const projectile of projectiles) {
      if (projectile.team === team) continue;
      const cell = sensors.detectedTorpedo(projectile, team);
      if (cell) threats.push({ column: cell.column, row: cell.row });
    }
    return { fleet, contacts, sunk, threats };
  }

  function createCommander(board, objective = elimination) {
    const { distance, center, neighbors, water, clear, reachable, estimate, spreads } = board;
    const memory = new Map();
    const patrol = new Map();
    const key = cell => cell.column + "," + cell.row;

    function remember(view, turn) {
      for (const id of view.sunk) memory.delete(id);
      for (const contact of view.contacts) memory.set(contact.id, { ...contact, turn });
      for (const [id, contact] of memory) {
        if (turn - contact.turn > 3 || (!view.contacts.some(other => other.id === id) &&
            view.fleet.some(ship => distance(ship, contact) <= contact.concealmentRange))) memory.delete(id);
      }
    }

    // Sweep across the public map, following a shortest water route around islands.
    function searchRoute(ship, view) {
      const sightings = [...memory.values()].sort((a, b) => b.turn - a.turn || distance(ship, a) - distance(ship, b));
      const index = view.fleet.indexOf(ship);
      const lanes = [0.5, 0.23, 0.77];
      let step = patrol.get(ship.id) || 0;
      function waypoint() {
        return { column: Math.floor(board.width * [0.48, 0.12, 0.88][step % 3]),
          row: Math.floor(board.height * lanes[(index + Math.floor(step / 3)) % 3]) };
      }
      if (distance(ship, waypoint()) <= 4) {
        step += 1;
        patrol.set(ship.id, step);
      }
      const goal = sightings[0] || waypoint();
      const queue = [ship], previous = new Map([[key(ship), null]]);
      let closest = ship;
      for (let i = 0; i < queue.length; i++) {
        const cell = queue[i];
        if (distance(cell, goal) < distance(closest, goal)) closest = cell;
        if (distance(cell, goal) <= 1) break;
        for (const next of neighbors(cell)) {
          if (previous.has(key(next)) || !water(next) || view.fleet.some(ally => key(ally) === key(next))) continue;
          previous.set(key(next), cell);
          queue.push(next);
        }
      }
      const route = [];
      while (closest !== ship) {
        route.push(closest);
        closest = previous.get(key(closest));
      }
      return route.reverse();
    }

    function danger(ship, cell, view) {
      const exposed = view.contacts.some(enemy => distance(cell, enemy) <= ship.concealmentRange);
      // Keep a scout in the band where it spots larger ships without being seen.
      let risk = ship.code === "DD" && exposed ? 54 : 0;
      const destination = center(cell);
      const heading = (cell.heading ?? ship.heading) * Math.PI / 180;
      for (const threat of view.threats) {
        const range = distance(cell, threat);
        risk += Math.max(0, 5 - range) * 40;
      }
      for (const target of view.contacts) {
        const range = distance(cell, target);
        if (range <= target.gunRange && clear(cell, target)) {
          const enemy = center(target);
          const bearing = Math.atan2(enemy.y - destination.y, enemy.x - destination.x);
          const broadside = Math.sin(bearing - heading) ** 2;
          const vulnerability = !ship.ready && exposed ? 1 + broadside : 1;
          risk += (target.code === "BB" ? 28 : 17) * (exposed ? 1 : 0.23) *
            (1.4 - range / target.gunRange) * vulnerability;
        }
        if (target.torpedoRange && range <= target.torpedoRange) {
          const from = center(target), to = center(cell);
          const angle = Math.atan2(to.y - from.y, to.x - from.x) - target.heading * Math.PI / 180;
          risk += (target.torpedoRange + 1 - range) * (1 + 3 * Math.sin(angle) ** 2);
        }
      }
      return risk * (2 - ship.health / ship.maxHealth);
    }

    function shot(ship, cell, view, ammo = ship.shellType) {
      if (ship.armed === false) return null;
      let best = null;
      for (const target of view.contacts) {
        if (distance(cell, target) > ship.gunRange || !clear(cell, target)) continue;
        const damage = estimate(ship, cell, target, ammo);
        if (damage <= 0) continue;
        const kill = Math.min(1, damage / target.health);
        const score = (Math.min(target.health, damage) + 95 * kill) * objective.targetValue(target, view);
        if (!best || score > best.score) best = { target, score };
      }
      return best;
    }

    function move(ship, view) {
      const route = view.contacts.length ? [] : searchRoute(ship, view);
      const goal = route[Math.min(ship.movementRange, route.length) - 1];
      const courseValue = (cell, destination) => {
        const from = center(cell), to = center(destination);
        const bearing = Math.atan2(to.y - from.y, to.x - from.x);
        return Math.cos(bearing - (cell.heading ?? ship.heading) * Math.PI / 180);
      };
      const score = cell => {
        let value = objective.positionValue(cell, ship, view) - danger(ship, cell, view);
        if (goal) value += 28 * courseValue(cell, goal) - 8 * distance(cell, goal);
        if (view.contacts.length) {
          const range = Math.min(...view.contacts.map(target => distance(cell, target)));
          const attack = shot(ship, cell, view);
          for (const contact of view.contacts) {
            const inSight = distance(cell, contact) <= contact.concealmentRange;
            const otherSpotter = view.fleet.some(ally => ally.id !== ship.id &&
              distance(ally, contact) <= contact.concealmentRange);
            if (inSight && !otherSpotter) value += 30;
          }
          if (ship.ready) value += attack?.score || 0;
          if (!attack) {
            const contact = view.contacts.reduce((closest, enemy) => distance(cell, enemy) < distance(cell, closest) ? enemy : closest);
            value += 18 * courseValue(cell, contact) - 6 * range;
          }
          else if (!ship.ready) value += 8;
          if (ship.tubes && range <= ship.torpedoRange / ship.torpedoTravelN) value += 22;
          if (attack && range < ship.concealmentRange && !ship.ready) value += range;
          if (!ship.ready && ship.health < ship.maxHealth * 0.45) value += 4 * range;
        }
        return value;
      };
      let best = ship, value = view.contacts.length ? score(ship) : -Infinity;
      for (const cell of reachable(ship, [...view.fleet, ...view.contacts])) {
        const candidate = score(cell);
        if (candidate > value + 0.01) {
          best = cell;
          value = candidate;
        }
      }
      return best === ship ? null : best;
    }

    function choose(view, turn) {
      remember(view, turn);
      const fleet = [...view.fleet].sort((a, b) => b.movementRange - a.movementRange);
      for (const ship of fleet) {
        if (ship.extinguish) return { id: ship.id, skill: "damage-control-party" };
        if (ship.repair && ship.maxHealth - ship.health >= ship.healAmount * 0.75)
          return { id: ship.id, skill: "repair-party" };
        if (ship.radar && (ship.spotted || [...memory.values()].some(contact => distance(ship, contact) <= ship.radarRange)) &&
            !view.contacts.some(target => distance(ship, target) <= ship.radarRange))
          return { id: ship.id, skill: "surveillance-radar" };
      }
      // Hold a sighting until every ally has had a chance to shoot.
      let reposition = null;
      for (const ship of fleet) {
        const id = ship.id;
        const attack = ship.ready && shot(ship, ship, view);
        const destination = !ship.moved && move(ship, view);
        if (destination) {
          const improvedShot = shot(ship, destination, view);
          if (ship.ready && improvedShot && (!attack || improvedShot.score > attack.score * 1.1)) {
            return { id, move: destination };
          }
          if (!reposition) reposition = { id, move: destination };
        }
        if (attack) {
          if (ship.boost) return { id, skill: "main-battery-reload-booster" };
          return { id, fire: attack.target };
        }
        if (ship.tubes && view.contacts.length) {
          const launch = spreads(ship, view);
          if (launch) return { id, launch };
        }
      }
      if (reposition) return reposition;
      // Switching locks the guns until the next round. Spend available shots first.
      for (const ship of fleet) {
        if (ship.reloading || ship.armed === false) continue;
        const ap = shot(ship, ship, view, "AP"), he = shot(ship, ship, view, "HE");
        let ammo = ship.shellType;
        if (ap && he) {
          if (he.score > ap.score * 1.05) ammo = "HE";
          if (ap.score > he.score * 1.05) ammo = "AP";
        } else if (ship.code === "DD") ammo = "HE";
        if (ammo !== ship.shellType) return { id: ship.id, ammo };
      }
      return null;
    }
    return { choose, remember };
  }

  const api = { observe, createCommander, elimination };
  root.NAVAL_AI = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
