(function (root) {
  "use strict";

  const DAMAGE_CONTROL = "damage-control-party";
  const LONG_DAMAGE_CONTROL_TYPES = new Set(["BB", "CV", "CVL", "CVE"]);
  const ONE_TURN_DAMAGE_CONTROL_TYPES = new Set(["DD", "DE"]);

  const definitions = {
    [DAMAGE_CONTROL]: {
      id: DAMAGE_CONTROL, name: "Damage Control Party", kind: "consumable", hotkey: "r",
      icon: "images/consumables/damage-control-party.png", charges: Infinity,
      text: "Clears active negative effects. Cooldown and protection depend on the ship type."
    },
    "surveillance-radar": {
      id: "surveillance-radar", name: "Surveillance Radar", kind: "consumable", hotkey: "y",
      icon: "images/consumables/surveillance-radar.png", range: 10, duration: 1, charges: 3, cooldown: 4,
      text: "Detects all enemy warships within 10 hexes, including through islands. Expires when Next Turn is clicked. Three uses; after expiry, four further Next Turn clicks are required before reuse."
    },
    "main-battery-reload-booster": {
      id: "main-battery-reload-booster", name: "Main Battery Reload Booster", kind: "consumable", hotkey: "o",
      icon: "images/consumables/main-battery-reload-booster.png", salvoBonus: 1, duration: 2, charges: 3, cooldown: 4,
      text: "Grants one additional salvo per turn, including the activation turn. Expires after Next Turn is clicked twice. Three uses; after expiry, four further Next Turn clicks are required before reuse."
    },
    "adrenaline-rush": {
      id: "adrenaline-rush", name: "Adrenaline Rush", kind: "passive", healthThreshold: 0.5, salvoBonus: 1,
      text: "Passive skill: while this ship's HP is below 50%, it can fire one additional salvo per turn."
    }
  };

  const hasSkill = (ship, id) => Boolean(ship?.skills?.includes(id));
  const turnsRemaining = (ship, id) => ship?.skillEffects?.[id] || 0;
  const cooldownRemaining = (ship, id) => ship?.skillCooldowns?.[id] || 0;
  const usesRemaining = (ship, id) => Math.max(0, definitions[id].charges - (ship?.skillUses?.[id] || 0));
  function adrenalineActive(ship) {
    return hasSkill(ship, "adrenaline-rush") && ship.health > 0 &&
      ship.health / ship.maxHealth < definitions["adrenaline-rush"].healthThreshold;
  }
  function salvoAllowance(ship) {
    return ship.gunAttacksPerTurn + (adrenalineActive(ship) ? definitions["adrenaline-rush"].salvoBonus : 0) +
      (turnsRemaining(ship, "main-battery-reload-booster") > 0 ? definitions["main-battery-reload-booster"].salvoBonus : 0);
  }
  function initialize(ship) {
    ship.skills = [...(ship.skills || [])];
    if (ship.code && ship.code !== "SS" && ship.code !== "SSV" && !hasSkill(ship, DAMAGE_CONTROL)) {
      ship.skills.push(DAMAGE_CONTROL);
    }
    ship.skillEffects = {};
    ship.skillUses = {};
    ship.skillCooldowns = {};
    ship.gunAttacksAllowance = ship.gunAttacksPerTurn;
    ship.gunAttacksSpentThisTurn = Math.max(0, ship.gunAttacksPerTurn - ship.gunAttacksRemaining);
    syncSalvoAllowance(ship);
    return ship;
  }
  function syncSalvoAllowance(ship) {
    const allowance = salvoAllowance(ship);
    ship.gunAttacksSpentThisTurn = Math.max(ship.gunAttacksSpentThisTurn, ship.gunAttacksAllowance - ship.gunAttacksRemaining);
    ship.gunAttacksRemaining = Math.max(0, allowance - ship.gunAttacksSpentThisTurn);
    ship.gunAttacksAllowance = allowance;
    ship.attacked = ship.gunAttacksRemaining <= 0;
  }
  function damageControlStatus(ship, phaseIndex) {
    const immunityPhase = ship?.statusImmunityPhase;
    if (immunityPhase != null && immunityPhase === phaseIndex) return { protection: "active", cooldown: 0 };
    if (immunityPhase > phaseIndex) return { protection: "pending", cooldown: 0 };
    const phasesUntilReady = (ship?.damageControlReadyPhase ?? phaseIndex) - phaseIndex;
    return { protection: null, cooldown: Math.max(0, Math.ceil(phasesUntilReady / 2)) };
  }

  function canActivate(ship, id, phaseIndex) {
    const skill = definitions[id];
    if (!(ship?.health > 0) || !hasSkill(ship, id) || skill?.kind !== "consumable") return false;
    if (id === DAMAGE_CONTROL) {
      return Number.isInteger(phaseIndex) && Boolean(ship.fires?.length) &&
        phaseIndex >= (ship.damageControlReadyPhase ?? phaseIndex);
    }
    return !turnsRemaining(ship, id) && !cooldownRemaining(ship, id) && usesRemaining(ship, id) > 0;
  }

  function activate(ship, id, phaseIndex) {
    if (!canActivate(ship, id, phaseIndex)) return false;
    if (id === DAMAGE_CONTROL) {
      ship.fires.length = 0;
      const protectsNextPhase = LONG_DAMAGE_CONTROL_TYPES.has(ship.code);
      ship.statusImmunityPhase = protectsNextPhase ? phaseIndex + 1 : null;
      // Long DCP starts cooling down at the boundary after the opposing phase.
      const cooldownStart = protectsNextPhase ? phaseIndex + 2 : phaseIndex;
      const cooldownTurns = ONE_TURN_DAMAGE_CONTROL_TYPES.has(ship.code) ? 1 : 2;
      ship.damageControlReadyPhase = cooldownStart + 2 * cooldownTurns;
      return true;
    }
    ship.skillEffects[id] = definitions[id].duration;
    ship.skillUses[id] = (ship.skillUses[id] || 0) + 1;
    syncSalvoAllowance(ship);
    return true;
  }
  function endTurn(ship) {
    for (const id of ship.skills) {
      if (turnsRemaining(ship, id) > 0) {
        ship.skillEffects[id] -= 1;
        if (ship.skillEffects[id] === 0) ship.skillCooldowns[id] = definitions[id].cooldown;
      } else if (cooldownRemaining(ship, id) > 0) {
        ship.skillCooldowns[id] -= 1;
      }
    }
    // Called exactly once for Next Turn, never for Change Phase.
    ship.gunAttacksAllowance = salvoAllowance(ship);
    ship.gunAttacksSpentThisTurn = 0;
    ship.gunAttacksRemaining = ship.gunAttacksAllowance;
    ship.attacked = false;
  }
  function revealedByRadar(target, observers, viewerTeam, hexDistance) {
    return target.health > 0 && target.team !== viewerTeam && observers.some((observer) =>
      observer.health > 0 && observer.team === viewerTeam && turnsRemaining(observer, "surveillance-radar") > 0 &&
      hexDistance(observer, target) <= definitions["surveillance-radar"].range);
  }

  root.NAVAL_COMBAT_SKILLS = {
    DAMAGE_CONTROL, definitions, hasSkill, turnsRemaining, cooldownRemaining, usesRemaining, adrenalineActive, salvoAllowance, initialize,
    syncSalvoAllowance, damageControlStatus, canActivate, activate, endTurn, revealedByRadar
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.NAVAL_COMBAT_SKILLS;
})(globalThis);
