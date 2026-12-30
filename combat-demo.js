(function () {
  "use strict";

  const concealmentDemo = document.body.dataset.mode === "concealment";
  const vsMode = document.body.dataset.mode === "vs";
  const developerMode = !concealmentDemo && !vsMode;
  const battleFlow = window.NAVAL_COMBAT_PHASES.createBattleFlow(developerMode ? "developer" : vsMode ? "vs" : "player");
  const trainingBattle = !developerMode;
  const MAPS = {
    "northern-lights": { name: "Northern Lights", kilometers: 48, columns: 56, rows: 48, land: "#3c424c", sea: "#010713" },
    "northern-waters": { name: "Northern Waters", kilometers: 42, columns: 49, rows: 42, land: "#5d5a51", sea: "#06272e" },
    trap: { name: "Trap", kilometers: 42, columns: 49, rows: 42, land: "#4c522c", sea: "#103c59" },
    "two-brothers": { name: "Two Brothers", kilometers: 42, columns: 49, rows: 42, land: "#4d4e3c", sea: "#163c3d" }
  };
  const TRAINING_MAP = { name: "Training Waters", kilometers: 48, columns: 56, rows: 48, land: "#56664b", sea: "#0b344a" };
  const SOUND_PATHS = {
    controlClick: "images/sounds/control-click.wav?v=navy-111",
    enterMatch: "images/sounds/enter-match.mp3?v=navy-111",
    hit: "images/sounds/hit.mp3?v=navy-111",
    hit2: "images/sounds/hit-2.mp3?v=navy-111",
    enemyDestroyed: "images/sounds/enemy-destroyed.mp3?v=navy-111",
    reloaded: [1, 2, 3].map((number) => `images/sounds/reloaded-${number}.mp3?v=navy-111`)
  };
  let activeMap = trainingBattle ? TRAINING_MAP : MAPS["northern-lights"];
  let COLUMNS = activeMap.columns;
  let ROWS = activeMap.rows;
  const HEX_WIDTH = 128;
  const HEX_HEIGHT = 112;
  const COLUMN_STEP = 96;
  let MAP_WIDTH = (COLUMNS - 1) * COLUMN_STEP + HEX_WIDTH;
  let MAP_HEIGHT = ROWS * HEX_HEIGHT + HEX_HEIGHT / 2;
  const MIN_FIT_RATIO = 0.9;
  const MAX_SCALE = 2.2;
  const ZOOM_FACTOR = 1.08;
  const PAN_MARGIN_RATIO = 0.12;
  const MAX_PAN_MARGIN = 120;
  const AMMO_CONFIRM_MS = 650;
  const MOVE_RANGE = 5;
  const ARRIVAL_HEADING_RADIUS = 3;
  const ATTACK_RANGE = 7;
  const TORPEDO_RANGE = 4;
  const TURN_DURATION = 300;
  const DEFAULT_CONCEALMENT = 10;
  const torpedoRules = window.NAVAL_TORPEDO_RULES;
  const torpedoGeometry = torpedoRules.createGeometry({ width: HEX_WIDTH, height: HEX_HEIGHT, step: COLUMN_STEP });
  const TORPEDO_STEP_MS = 720;
  // Clear the ship's rotating icon, then space the parked markers across the launch side.
  const TORPEDO_MARKER_CLEARANCE = 72;
  const TORPEDO_MARKER_SPACING = 13;
  const { createCombatRules, FIRE_ZONES, startSalvoFires, tickFires, turnAngle, courseBearing, planCourses,
    planFullRudderCourses, planNewOrleansRudderCourses, torpedoBearingAllowed } = window.NAVAL_COMBAT_RULES;
  const combatRules = createCombatRules(window.NAVAL_UNIT_TYPES);
  const skillRules = window.NAVAL_COMBAT_SKILLS;
  const { MIN_AP_SHELL_VELOCITY, hexDistance } = combatRules;
  const unitTypeByCode = new Map(window.NAVAL_UNIT_TYPES.map((type) => [type.code, type]));
  const ATTACK_CODES = new Set(window.NAVAL_UNIT_TYPES.filter((type) => type.gun).map((type) => type.code));
  const TORPEDO_CODES = new Set(window.NAVAL_UNIT_TYPES.filter((type) => type.torpedo).map((type) => type.code));
  const ARRIVAL_TURN_LIMITS = { submarine: 60, escort: 60, cruiser: 45, capital: 35, aviation: 35, coastal: 35, support: 35 };
  const TRAVEL_TURN_ANGLES = { DD: 180, CL: 120, CA: 120, CB: 120, BB: 90 };
  const WRECK_TURNS = { Subs: 0, Light: 1, Med: 2, Heavy: 3 };
  const unitTemplates = new Map([
    ...window.NAVAL_UNIT_TYPES.map(({ code, label, group }) => [code, { code, label, group }]),
    ...Object.entries(window.SHIP_COMBAT_DATA).map(([label, stats]) => [
      label.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      { ...stats, label, group: unitTypeByCode.get(stats.code).group }
    ])
  ]);
  const shipTypes = trainingBattle ? [
    ["uss-fletcher", "friendly", 17, 24], ["uss-new-orleans", "friendly", 15, 25], ["uss-north-carolina", "friendly", 14, 18],
    ["uss-fletcher", "enemy", 38, 30], ["uss-new-orleans", "enemy", 43, 27], ["uss-north-carolina", "enemy", 34, 27]
  ].map(([key, team, column, row], index) => createUnitState({ ...unitTemplates.get(key), column, row, heading: team === "friendly" ? 0 : 180 }, `${team}-${key}-${index}`, team)) : [];
  let unitSequence = shipTypes.length;

  function createUnitState(ship, id, team) {
    const stats = unitTypeByCode.get(ship.code);
    const arrivalTurnLimit = ARRIVAL_TURN_LIMITS[stats.group];
    return skillRules.initialize({
      ...ship,
      id,
      team,
      heading: ship.heading ?? 0,
      arrivalTurnLimit,
      travelTurnAngle: TRAVEL_TURN_ANGLES[ship.code] ?? 2 * arrivalTurnLimit,
      moved: false,
      attacked: false,
      torpedoed: false,
      airUsed: false,
      health: ship.health ?? stats.health,
      maxHealth: ship.health ?? stats.health,
      fires: [],
      speedKnots: ship.speedKnots ?? null,
      movementRange: ship.movementRange ?? MOVE_RANGE,
      apShellVelocity: ship.apShellVelocity ?? null,
      heShellVelocity: ship.heShellVelocity ?? ship.apShellVelocity ?? null,
      heAlphaDamage: ship.heAlphaDamage ?? Math.round((ship.alphaDamage ?? ship.gunDamage ?? stats.gun ?? 0) * 0.6),
      mainGunCaliberMm: ship.mainGunCaliberMm ?? stats.caliber ?? null,
      gunReloadPending: false,
      gunDamage: ship.gunDamage ?? stats.gun ?? 0,
      shellType: "AP",
      shellCount: ship.shellCount ?? (stats.gun ? 3 : 0),
      alphaDamage: ship.alphaDamage ?? ship.gunDamage ?? stats.gun ?? 0,
      lastSalvo: null,
      torpedoCount: ship.torpedoCount ?? 3,
      torpedoAlphaDamage: ship.torpedoAlphaDamage ?? Math.round((ship.torpedoDamage ?? stats.torpedo ?? 0) / (ship.torpedoCount ?? 3)),
      torpedoSpeedKnots: ship.torpedoSpeedKnots ?? null,
      torpedoTravelN: ship.torpedoTravelN ?? 2,
      torpedoConcealmentRange: ship.torpedoConcealmentRange ?? 2,
      gunRange: ship.gunRange || ATTACK_RANGE,
      gunAttacksPerTurn: ship.gunAttacksPerTurn || 1,
      gunAttacksRemaining: ship.gunAttacksPerTurn || 1,
      returnFireSalvos: 0,
      torpedoRange: ship.torpedoRange || TORPEDO_RANGE,
      torpedoReloadDuration: ship.torpedoReloadDuration || 0,
      torpedoReloadRemaining: 0,
      concealmentRange: ship.concealmentRange || DEFAULT_CONCEALMENT,
      angleWhenFiring: null,
      broadsideWhenFiring: null,
      sunkTurn: null,
      wreckClassification: null,
      wreckTurnsRemaining: null,
      actions: [...stats.actions]
    });
  }

  const trainingIslandShapes = [
    { column: 3, row: 4, width: 5, height: 6 },
    { column: 14, row: 8, width: 4, height: 5 },
    { column: 27, row: 5, width: 6, height: 4 },
    { column: 43, row: 7, width: 6, height: 7 },
    { column: 7, row: 20, width: 5, height: 8 },
    { column: 34, row: 22, width: 1.6, height: 2.6 },
    { column: 38, row: 20, width: 5, height: 5 },
    { column: 13, row: 34, width: 7, height: 5 },
    { column: 29, row: 37, width: 5, height: 8 },
    { column: 45, row: 34, width: 5, height: 6 },
    { column: 4, row: 45, width: 6, height: 5 },
    { column: 20, row: 47, width: 4, height: 4 },
    { column: 39, row: 46, width: 7, height: 5 }
  ];

  const landCells = new Set();
  let landMask = new Uint8Array(COLUMNS * ROWS);
  const lineOfFireCache = new Map();
  let baseLandCells = new Set();
  const terrainEdits = new Map();
  const paintedTerrainCells = new Map();

  function buildTrainingLand() {
    for (let column = 0; column < COLUMNS; column += 1) {
      for (let row = 0; row < ROWS; row += 1) {
        const isLand = trainingIslandShapes.some((island, index) => {
          const x = (column - island.column) / island.width;
          const y = (row - island.row) / island.height;
          const edgeVariation = ((column * 17 + row * 29 + index * 11) % 9 - 4) * 0.035;
          return x * x + y * y < 1 + edgeVariation;
        });
        if (isLand && !(row === 24 && column >= 17 && column <= 32)) landCells.add(`${column},${row}`);
      }
    }
  }

  const viewport = document.querySelector("#hex-map-viewport");
  const tacticalBoard = document.querySelector(".tactical-board");
  const stage = document.querySelector("#hex-map-stage");
  const map = document.querySelector("#hex-map");
  const unitReadout = document.querySelector("#unit-readout");
  const detailPanel = document.querySelector("#unit-detail-panel");
  const detailCode = document.querySelector("#unit-detail-code");
  const detailName = document.querySelector("#unit-detail-name");
  const detailPortrait = document.querySelector("#unit-detail-portrait");
  const profilesByName = new Map(window.CHARACTERS.filter((profile) => !profile.placeholder).map((profile) => [profile.name, profile]));
  const detailCategory = document.querySelector("#unit-detail-category");
  const detailHealth = document.querySelector("#unit-detail-health");
  const detailAmmo = document.querySelector("#unit-detail-ammo");
  const detailSalvo = document.querySelector("#unit-detail-salvo");
  const detailLastSalvo = document.querySelector("#unit-detail-last-salvo");
  const detailTorpedo = document.querySelector("#unit-detail-torpedo");
  const detailStatus = document.querySelector("#unit-detail-status");
  const detailInstruction = document.querySelector("#unit-detail-instruction");
  const detailTurrets = document.querySelector("#unit-detail-turrets");
  const detailTurretCount = document.querySelector("#unit-detail-turret-count");
  const detailTurretCircles = document.querySelector("#unit-detail-turret-circles");
  const detailClose = document.querySelector("#unit-detail-close");
  const detailCollapse = document.querySelector("#unit-detail-collapse");
  const detailHeading = document.querySelector(".unit-detail-heading");
  const exitCombatLink = document.querySelector(".combat-turn-hud a");
  const nextTurnButton = document.querySelector("#next-turn");
  const turnNumber = document.querySelector("#turn-number");
  const phaseName = document.querySelector("#phase-name");
  const phaseButtonLabel = document.querySelector("#phase-button-label");
  const gunOrderButton = document.querySelector("#gun-order");
  const torpedoOrderButton = document.querySelector("#torpedo-order");
  const turnInPlaceButton = document.createElement("button");
  turnInPlaceButton.type = "button";
  turnInPlaceButton.textContent = "Turn in place";
  turnInPlaceButton.hidden = true;
  torpedoOrderButton.after(turnInPlaceButton);
  turnInPlaceButton.addEventListener("click", () => moveSelectedUnit());
  const fireRemainingButton = document.querySelector("#fire-remaining-salvos");
  const apButton = document.querySelector("#load-ap-shells");
  const heButton = document.querySelector("#load-he-shells");
  const consumableButtons = [...document.querySelectorAll("[data-consumable]")];
  const developerPanel = document.querySelector("#developer-panel");
  const developerDragHandle = document.querySelector("#developer-panel-drag");
  const mapSelector = document.querySelector("#developer-map");
  const mapSummary = document.querySelector("#map-summary");
  const developerPanelToggle = document.querySelector("#developer-panel-toggle");
  const developerTeam = document.querySelector("#developer-team");
  const developerType = document.querySelector("#developer-type");
  const developerAdd = document.querySelector("#developer-add");
  const developerInstruction = document.querySelector("#developer-instruction");
  const developerUnitLists = document.querySelector("#developer-unit-lists");
  const setupToggle = document.querySelector("#setup-mode-toggle");
  const setupExport = document.querySelector("#setup-export");
  const setupImport = document.querySelector("#setup-import");
  const setupCodeOutput = document.querySelector("#setup-code-output");
  const setupCodeInput = document.querySelector("#setup-code-input");
  const setupMessage = document.querySelector("#setup-message");
  const terrainEditToggle = document.querySelector("#terrain-edit-toggle");
  const terrainBrushLand = document.querySelector("#terrain-brush-land");
  const terrainBrushSea = document.querySelector("#terrain-brush-sea");
  const terrainExport = document.querySelector("#terrain-export");
  const terrainCopy = document.querySelector("#terrain-copy");
  const terrainCodeOutput = document.querySelector("#terrain-code-output");
  const terrainEditMessage = document.querySelector("#terrain-edit-message");
  const logToggle = document.querySelector("#combat-log-toggle");
  const logPanel = document.querySelector("#combat-log-panel");
  const logClose = document.querySelector("#combat-log-close");
  const logEntries = document.querySelector("#combat-log-entries");
  const logCount = document.querySelector("#combat-log-count");
  const tileElements = new Map();
  const highlightedTiles = new Set();
  const unitElements = new Map();
  const torpedoes = [];
  const torpedoElements = new Map();
  const torpedoPreviewTiles = new Set();
  let torpedoSequence = 0;
  const concealmentOutline = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  concealmentOutline.setAttribute("viewBox", `0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`);
  concealmentOutline.setAttribute("class", "concealment-outline");
  concealmentOutline.innerHTML = '<polygon data-range="concealment" fill="none" stroke="white" stroke-width="3" stroke-dasharray="12 9" />' +
    '<polygon data-range="gun" fill="none" stroke="#ef6c63" stroke-width="3" stroke-dasharray="12 9" />' +
    '<polygon data-range="torpedo" fill="none" stroke="#57dce8" stroke-width="3" stroke-dasharray="12 9" />';
  concealmentOutline.setAttribute("hidden", "");
  concealmentOutline.style.display = "none";
  let scale = 1;
  let dragState = null;
  let detailDragState = null;
  let developerDragState = null;
  let ignoreNextTileClick = false;
  let selectedUnit = null;
  let inspectedEnemy = null;
  let reachableState = null;
  let arrivalHeading = null;
  let attackCells = new Set();
  let mode = null;
  let isAnimating = false;
  let battleResult = null;
  const playerObjective = concealmentDemo ? window.NAVAL_AI.elimination : null;
  const redCommander = concealmentDemo ? createRedCommander() : null;
  let firingRemainingSalvos = false;
  let placementOrder = null;
  let setupMode = false;
  let terrainMode = false;
  let terrainBrush = "land";
  let pendingAmmo = null;
  let ammoConfirmTimer = 0;
  const soundBank = new Map();
  Object.values(SOUND_PATHS).flat().forEach((path) => {
    const audio = new Audio(path);
    audio.preload = "auto";
    soundBank.set(path, audio);
  });
  let enterMatchPlayed = false;
  let enterMatchAttempting = false;

  function playEffect(path, volume = 0.75) {
    const audio = soundBank.get(path)?.cloneNode();
    if (!audio) return;
    audio.volume = volume;
    audio.play()?.catch(() => {});
  }

  function playEnterMatch() {
    if (enterMatchPlayed || enterMatchAttempting) return;
    enterMatchAttempting = true;
    const audio = soundBank.get(SOUND_PATHS.enterMatch);
    audio.volume = 0.75;
    audio.play().then(() => {
      enterMatchPlayed = true;
      window.removeEventListener("pointerdown", playEnterMatch, true);
      window.removeEventListener("keydown", playEnterMatch, true);
    }).catch(() => { enterMatchAttempting = false; });
  }

  function playRandomReloaded() {
    playEffect(SOUND_PATHS.reloaded[Math.floor(Math.random() * SOUND_PATHS.reloaded.length)]);
  }

  function shipIsDetected(ship) {
    const opposingTeam = ship.team === "friendly" ? "enemy" : "friendly";
    return combatRules.isDetected(ship, shipTypes) || skillRules.revealedByRadar(ship, shipTypes, opposingTeam, hexDistance);
  }

  function visibleToTeam(ship, team) {
    return ship.team === team || (ship.health > 0
      ? shipIsDetected(ship)
      : ship.knownSunkTeams?.includes(team));
  }

  function unitIsVisible(ship) {
    return developerMode || Boolean(visibleToTeam(ship, battleFlow.viewTeam));
  }

  function recordEvent(message, subjects = [], audience) {
    const item = document.createElement("li");
    item.dataset.audience = (audience || ["friendly", "enemy"].filter((team) =>
      subjects.every((ship) => visibleToTeam(ship, team)))).join(" ");
    const turn = document.createElement("time");
    turn.textContent = `Turn ${battleFlow.turn} · ${battleFlow.phase === "green" ? "Green" : "Red"} phase`;
    const description = document.createElement("span");
    description.textContent = message;
    item.append(turn, description);
    logEntries.appendChild(item);
    refreshLogVisibility();
    logEntries.scrollTop = logEntries.scrollHeight;
  }

  function refreshLogVisibility() {
    let count = 0;
    for (const item of logEntries.children) {
      item.hidden = !developerMode && !item.dataset.audience.split(" ").includes(battleFlow.viewTeam);
      if (!item.hidden) count += 1;
    }
    logCount.textContent = String(count);
  }

  function setLogOpen(open) {
    logPanel.classList.toggle("is-open", open);
    logPanel.inert = !open;
    logPanel.setAttribute("aria-hidden", String(!open));
    logToggle.setAttribute("aria-expanded", String(open));
  }

  function cellKey(column, row) {
    return `${column},${row}`;
  }

  function parseCellKey(key) {
    const [column, row] = key.split(",").map(Number);
    return { column, row };
  }

  function cellCenter(column, row) {
    return {
      x: column * COLUMN_STEP + HEX_WIDTH / 2,
      y: row * HEX_HEIGHT + (column % 2 ? HEX_HEIGHT / 2 : 0) + HEX_HEIGHT / 2
    };
  }

  function coordinateLabel(column, row) {
    let value = column + 1;
    let letters = "";
    while (value > 0) {
      value -= 1;
      letters = String.fromCharCode(65 + value % 26) + letters;
      value = Math.floor(value / 26);
    }
    return `${letters}${row + 1}`;
  }

  function renderIcon(code) {
    const submarine = '<rect x="8" y="8" width="8" height="32"/><polygon points="26,8 91,24 26,40"/>';
    const destroyer = '<polygon points="8,8 91,24 8,40"/>';
    const cruiser = '<polygon points="8,8 43,8 28,40 8,40"/><polygon points="51,8 66,8 91,24 66,40 38,40"/>';
    const battleship = '<polygon points="8,8 37,8 22,40 8,40"/><polygon points="45,8 58,8 42,40 28,40"/><polygon points="67,8 91,24 67,40 49,40"/>';
    const carrier = '<rect x="8" y="8" width="47" height="14"/><rect x="8" y="27" width="47" height="13"/><polygon points="61,8 73,8 92,24 73,40 61,40"/>';
    const monitor = '<polygon points="7,14 21,8 68,8 92,24 68,40 21,40 7,34"/><rect x="27" y="16" width="26" height="16" rx="8"/>';
    const repairShip = '<path fill-rule="evenodd" d="M4 14 19 8H67L93 24 67 40H19L4 34 10 24ZM37 15H49V20H55V28H49V33H37V28H31V20H37Z"/>';
    const shapes = {
      SS: submarine, SSV: submarine, DD: destroyer, DE: destroyer,
      CL: cruiser, CA: cruiser, CB: cruiser, BC: battleship,
      BB: battleship, BBV: battleship, CV: carrier, CVL: carrier,
      CVE: carrier, BM: monitor, AR: repairShip
    };
    return `<svg viewBox="0 0 96 48" aria-hidden="true" focusable="false">${shapes[code]}</svg>`;
  }

  function updateShore(tile, column, row) {
    const isLand = landCells.has(cellKey(column, row));
    // Each bit marks a coastline in the order returned by neighborPositions.
    // The two 8×8 sprite sheets contain all 64 combinations of exposed edges.
    let edges = 0;
    neighborPositions(column, row).forEach((neighbor, index) => {
      if (insideMap(neighbor) && landCells.has(cellKey(neighbor.column, neighbor.row)) !== isLand) {
        edges |= 1 << index;
      }
    });
    tile.classList.toggle("has-shore", edges !== 0);
    if (edges) {
      tile.style.setProperty("--shore-position", `${-(edges % 8) * HEX_WIDTH - 1}px ${-Math.floor(edges / 8) * HEX_HEIGHT - 1}px`);
    } else {
      tile.style.removeProperty("--shore-position");
    }
  }

  function renderMap() {
    map.replaceChildren();
    tileElements.clear();
    highlightedTiles.clear();
    lineOfFireCache.clear();
    landMask = new Uint8Array(COLUMNS * ROWS);
    unitElements.clear();
    torpedoElements.clear();
    map.style.width = `${MAP_WIDTH}px`;
    map.style.height = `${MAP_HEIGHT}px`;
    map.style.setProperty("--map-land-color", activeMap.land);
    map.style.setProperty("--map-sea-color", activeMap.sea);
    tacticalBoard.style.setProperty("--map-land-color", activeMap.land);
    tacticalBoard.style.setProperty("--map-sea-color", activeMap.sea);
    concealmentOutline.setAttribute("viewBox", `0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`);
    const mapKey = Object.keys(MAPS).find((name) => MAPS[name] === activeMap);
    tacticalBoard.dataset.terrain = mapKey || "training";
    for (let column = 0; column < COLUMNS; column += 1) {
      for (let row = 0; row < ROWS; row += 1) {
        const key = cellKey(column, row);
        const isLand = landCells.has(key);
        landMask[row * COLUMNS + column] = Number(isLand);
        const terrain = isLand ? "land" : "sea";
        const tile = document.createElement("button");
        tile.className = `hex-cell ${terrain}-hex`;
        if (column === 0 || row === 0 || column === COLUMNS - 1 || row === ROWS - 1) tile.classList.add("map-edge");
        if (paintedTerrainCells.get(mapKey)?.has(key)) tile.classList.add("terrain-painted");
        if (terrainEdits.get(mapKey)?.has(key)) {
          tile.classList.add(terrain === "land" ? "terrain-edited-land" : "terrain-edited-sea");
        }
        tile.type = "button";
        tile.dataset.cell = key;
        const left = column * COLUMN_STEP;
        const top = row * HEX_HEIGHT + (column % 2 ? HEX_HEIGHT / 2 : 0);
        tile.style.left = `${left}px`;
        tile.style.top = `${top}px`;
        tile.style.setProperty("--texture-position", `${-left - 1}px ${-top - 1}px`);
        updateShore(tile, column, row);
        tile.tabIndex = -1;
        if (terrain === "land") tile.setAttribute("aria-disabled", "true");
        tile.setAttribute("aria-label", `${coordinateLabel(column, row)} · ${terrain}`);
        tile.addEventListener("pointerenter", (event) => {
          if (event.pointerType !== "touch") previewMovementFacing(key);
        });
        tile.addEventListener("pointerleave", (event) => {
          if (event.pointerType !== "touch") restoreCommittedFacing();
        });
        tile.addEventListener("click", () => handleTileClick(key));
        tile.addEventListener("contextmenu", (event) => handleTileRightClick(event, key));
        tileElements.set(key, tile);
        map.appendChild(tile);
      }
    }

    map.appendChild(concealmentOutline);
    shipTypes.forEach(renderUnit);
    torpedoes.forEach(renderTorpedo);
    updateDetection();
    renderDeveloperLists();
  }

  function changeMap(key, clearBoard = true) {
    const nextMap = MAPS[key];
    if (!nextMap || isAnimating) return false;
    const landRows = window.NAVAL_MAP_TERRAIN?.[key];
    if (!landRows || landRows.length !== nextMap.rows) return false;
    if (clearBoard) {
      deselectUnit();
      shipTypes.splice(0);
      torpedoes.splice(0);
      if (setupCodeOutput) setupCodeOutput.value = "";
      unitSequence = 0;
      battleFlow.reset();
      refreshPhaseUI();
      developerInstruction.textContent = `${nextMap.name} loaded. All deployed units were cleared.`;
    }
    activeMap = nextMap;
    COLUMNS = nextMap.columns;
    ROWS = nextMap.rows;
    MAP_WIDTH = (COLUMNS - 1) * COLUMN_STEP + HEX_WIDTH;
    MAP_HEIGHT = ROWS * HEX_HEIGHT + HEX_HEIGHT / 2;
    landCells.clear();
    landRows.forEach((columns, row) => columns.forEach((column) => landCells.add(cellKey(column, row))));
    baseLandCells = new Set(landCells);
    for (const [cell, isLand] of terrainEdits.get(key) || []) {
      if (isLand) landCells.add(cell);
      else landCells.delete(cell);
    }
    renderMap();
    resetView();
    mapSummary.textContent = `${nextMap.name} · ${nextMap.kilometers} × ${nextMap.kilometers} km · ${COLUMNS} × ${ROWS} hexes`;
    if (clearBoard) {
      logEntries.replaceChildren();
      logCount.textContent = "0";
    }
    recordEvent(`${nextMap.name} loaded${clearBoard ? "; deployed ships cleared" : ""}.`);
    return true;
  }

  function renderUnit(shipType) {
    const marker = document.createElement("button");
    marker.className = `map-unit team-${shipType.team}`;
    marker.type = "button";
    marker.dataset.shipType = shipType.code;
    marker.dataset.unitId = shipType.id;
    marker.dataset.heading = String(shipType.heading);
    marker.style.setProperty("--heading", `${shipType.heading}deg`);
    positionMarker(marker, shipType.column, shipType.row);
    marker.setAttribute("aria-label", `${shipType.team} ${shipType.code}: ${shipType.label}`);
    const actionSegments = shipType.actions.map((action) => `<i data-action="${action}"></i>`).join("");
    const fireMarkers = FIRE_ZONES.map((zone) => `<span class="unit-fire" data-zone="${zone}" aria-hidden="true" hidden></span>`).join("");
    marker.innerHTML = `<span class="unit-name" aria-hidden="true"></span><span class="map-unit-icon">${renderIcon(shipType.code)}${fireMarkers}</span><span class="unit-detection-dot" aria-hidden="true"></span><span class="unit-health" aria-hidden="true"><i></i></span><span class="unit-actions" aria-hidden="true">${actionSegments}</span>`;
    const unitName = marker.querySelector(".unit-name");
    unitName.textContent = shipType.label.replace(/^USS\s+/i, "");
    marker.addEventListener("click", (event) => handleUnitClick(event, marker, shipType));
    marker.addEventListener("contextmenu", (event) => beginAttackMode(event, marker, shipType));
    marker.addEventListener("pointerenter", (event) => {
      if (event.pointerType !== "touch") previewMovementFacing(cellKey(shipType.column, shipType.row));
    });
    marker.addEventListener("pointerleave", (event) => {
      if (event.pointerType === "touch") return;
      if (arrivalHeading) restoreCommittedFacing();
      else clearTorpedoPreview();
    });
    unitElements.set(shipType.id, marker);
    map.appendChild(marker);
    refreshUnitDisplay(shipType);
  }

  function actionIsUsed(shipType, action) {
    if (shipType.health <= 0) return true;
    if (action === "move") return shipType.moved;
    if (action === "gun") return shipType.gunAttacksRemaining <= 0 || shipType.gunReloadPending;
    if (action === "torpedo") return shipType.torpedoed;
    return shipType.airUsed;
  }

  function gunsReady(ship) {
    return ship && ship.health > 0 && ATTACK_CODES.has(ship.code) &&
      ship.gunAttacksRemaining > 0 && !ship.gunReloadPending;
  }

  function torpedoesReady(ship) {
    return ship.health > 0 && TORPEDO_CODES.has(ship.code) && !ship.torpedoed && ship.torpedoReloadRemaining <= 0;
  }

  function loadedAlpha(ship) {
    return ship.shellType === "HE" ? ship.heAlphaDamage : ship.alphaDamage;
  }

  function loadedShellVelocity(ship) {
    return ship.shellType === "HE" ? ship.heShellVelocity : ship.apShellVelocity;
  }

  function refreshUnitDisplay(shipType) {
    const marker = unitElements.get(shipType.id);
    if (!marker) return;
    const healthPercent = Math.max(0, shipType.health / shipType.maxHealth * 100);
    marker.querySelector(".unit-health i").style.width = `${healthPercent}%`;
    const isSunk = shipType.health <= 0;
    marker.querySelectorAll(".unit-fire").forEach((flame) => {
      flame.hidden = isSunk || !shipType.fires.some((fire) => fire.zone === flame.dataset.zone);
    });
    const isDeathMarker = isSunk && shipType.wreckTurnsRemaining === 0;
    marker.classList.toggle("is-destroyed", isSunk);
    marker.classList.toggle("is-wreck", isSunk && !isDeathMarker);
    marker.classList.toggle("is-death-marker", isDeathMarker);
    marker.querySelector(".unit-health").hidden = isSunk;
    marker.querySelector(".unit-actions").hidden = isSunk || !battleFlow.canControl(shipType);
    marker.querySelector(".unit-detection-dot").hidden = !developerMode && shipType.team !== battleFlow.viewTeam;
    if (isDeathMarker) marker.setAttribute("aria-label", `${shipType.team} death marker: ${shipType.label}, sunk at ${coordinateLabel(shipType.column, shipType.row)}`);
    else if (isSunk) marker.setAttribute("aria-label", `${shipType.team} wreck: ${shipType.label}, sunk at ${coordinateLabel(shipType.column, shipType.row)}`);
    else marker.setAttribute("aria-label", `${shipType.team} ${shipType.code}: ${shipType.label}, ${shipType.health} of ${shipType.maxHealth} health`);
    marker.querySelectorAll(".unit-actions i").forEach((segment) => {
      segment.classList.toggle("is-used", actionIsUsed(shipType, segment.dataset.action));
    });
    refreshDeathMarkerVisibility();
  }

  function refreshDeathMarkerVisibility() {
    shipTypes.forEach((ship) => {
      if (ship.health > 0 || ship.wreckTurnsRemaining !== 0) return;
      const marker = unitElements.get(ship.id);
      if (!marker) return;
      const occupiedByLivingUnit = shipTypes.some((other) => other.health > 0 && cellKey(other.column, other.row) === cellKey(ship.column, ship.row));
      marker.classList.toggle("is-obscured", occupiedByLivingUnit);
    });
  }

  function updateConcealmentOutline(ship, showWeapons = false) {
    if (!ship || ship.health <= 0) {
      concealmentOutline.setAttribute("hidden", "");
      concealmentOutline.style.display = "none";
      return;
    }
    const { x, y } = cellCenter(ship.column, ship.row);
    const ranges = {
      concealment: ship.concealmentRange,
      gun: showWeapons && ATTACK_CODES.has(ship.code) ? ship.gunRange : 0,
      torpedo: showWeapons && TORPEDO_CODES.has(ship.code) ? ship.torpedoRange : 0
    };
    Object.entries(ranges).forEach(([name, radius]) => {
      const outline = concealmentOutline.querySelector(`[data-range="${name}"]`);
      outline.style.display = radius ? "" : "none";
      if (!radius) return;
      const horizontal = radius * COLUMN_STEP + HEX_WIDTH / 2;
      const vertical = radius * HEX_HEIGHT + HEX_HEIGHT / 2;
      outline.setAttribute("points", [
        [x, y - vertical], [x + horizontal, y - vertical / 2], [x + horizontal, y + vertical / 2],
        [x, y + vertical], [x - horizontal, y + vertical / 2], [x - horizontal, y - vertical / 2]
      ].map((point) => point.join(",")).join(" "));
    });
    concealmentOutline.removeAttribute("hidden");
    concealmentOutline.style.display = "";
  }

  function updateDetection() {
    if (redCommander) redCommander.remember(redObservation(), battleFlow.turn);
    shipTypes.forEach((ship) => {
      const marker = unitElements.get(ship.id);
      if (!marker) return;
      const detected = shipIsDetected(ship);
      // A ship is revealed when an opponent enters the ship's own concealment radius.
      const visible = unitIsVisible(ship);
      const wasConcealed = marker.classList.contains("is-concealed-enemy");
      marker.classList.toggle("is-detected", detected);
      marker.classList.toggle("is-concealed-enemy", !visible);
      if (!developerMode && ship.team !== battleFlow.viewTeam && marker.dataset.detectionInitialized === "true" &&
          marker.dataset.viewTeam === battleFlow.viewTeam && wasConcealed !== !visible) {
        recordEvent(visible ? `Enemy contact spotted: ${ship.label}.` : `Contact lost: ${ship.label}.`, [], [battleFlow.viewTeam]);
      }
      marker.dataset.viewTeam = battleFlow.viewTeam || "developer";
      marker.dataset.detectionInitialized = "true";
    });
    refreshTorpedoVisibility();
  }

  function renderDeveloperLists() {
    if (!developerMode) return;
    developerUnitLists.innerHTML = ["friendly", "enemy"].map((team) => {
      const units = shipTypes.filter((ship) => ship.team === team && ship.health > 0);
      const sunkUnits = shipTypes.filter((ship) => ship.team === team && ship.health <= 0);
      const rows = units.length ? units.map((ship) => `
        <div class="developer-unit-row">
          <span><strong>${ship.code}</strong>${ship.label.startsWith("USS ") ? ` ${ship.label}` : ""} · ${coordinateLabel(ship.column, ship.row)} · ${ship.health}/${ship.maxHealth}</span>
          <button type="button" data-delete-unit="${ship.id}" aria-label="Delete ${ship.code}">×</button>
        </div>`).join("") : `<p class="developer-empty">No ${team} units</p>`;
      const sunkRows = sunkUnits.map((ship) => {
        const status = ship.wreckTurnsRemaining > 0 ? `Wreck · ${ship.wreckTurnsRemaining} turn${ship.wreckTurnsRemaining === 1 ? "" : "s"}` : "Death marker";
        return `<div class="developer-unit-row developer-sunk-row">
          <button type="button" class="developer-sunk-select" data-inspect-sunk="${ship.id}"><strong>${ship.code}</strong>${ship.label.startsWith("USS ") ? ` ${ship.label}` : ""} · ${coordinateLabel(ship.column, ship.row)} · ${status}</button>
          <button type="button" data-delete-unit="${ship.id}" aria-label="Remove ${ship.code} record">×</button>
        </div>`;
      }).join("");
      return `<section><h3>${team}</h3>${rows}${sunkRows ? `<h3 class="developer-sunk-heading">Sunk</h3>${sunkRows}` : ""}</section>`;
    }).join("");
  }

  function showPlacementArea() {
    clearTacticalHighlights();
    const occupied = occupiedCells(null);
    tileElements.forEach((tile, key) => {
      if ((setupMode || !landCells.has(key)) && !occupied.has(key)) highlightTile(key, "is-placement");
    });
  }

  function beginPlacement() {
    if (isAnimating || !developerMode) return;
    deselectUnit();
    placementOrder = { team: developerTeam.value, code: developerType.value };
    developerInstruction.textContent = `Select an empty ${setupMode ? "hex" : "sea hex"} for the ${placementOrder.team} ${placementOrder.code}.`;
    showPlacementArea();
  }

  function placeUnit(key) {
    if (!developerMode || !placementOrder || (!setupMode && landCells.has(key)) || occupiedCells(null).has(key)) return;
    const template = unitTemplates.get(placementOrder.code);
    const cell = parseCellKey(key);
    const unit = createUnitState({
      ...template,
      templateId: placementOrder.code,
      column: cell.column,
      row: cell.row
    }, `${placementOrder.team}-${template.code}-${++unitSequence}`, placementOrder.team);
    shipTypes.push(unit);
    renderUnit(unit);
    updateDetection();
    developerInstruction.textContent = `${unit.team} ${unit.code} deployed at ${coordinateLabel(cell.column, cell.row)}.`;
    placementOrder = null;
    clearTacticalHighlights();
    renderDeveloperLists();
    recordEvent(`${unit.team} ${unit.label} deployed at ${coordinateLabel(cell.column, cell.row)}.`);
  }

  function setSetupMode(enabled) {
    if (isAnimating || !developerMode) return;
    if (enabled && terrainMode) setTerrainMode(false);
    deselectUnit();
    setupMode = enabled;
    setupToggle.textContent = enabled ? "Finish setting up" : "Enter setting up mode";
    setupToggle.setAttribute("aria-pressed", String(enabled));
    setupExport.disabled = !enabled;
    nextTurnButton.disabled = enabled;
    setupMessage.textContent = enabled
      ? "Place either side on any unoccupied hex, then generate a layout code."
      : "Setup mode lets you place units on any unoccupied hex.";
    recordEvent(enabled ? "Setup mode enabled." : "Setup mode finished.");
  }

  function setTerrainMode(enabled) {
    if (isAnimating || !developerMode) return;
    if (enabled && setupMode) setSetupMode(false);
    deselectUnit();
    terrainMode = enabled;
    terrainEditToggle.setAttribute("aria-pressed", String(enabled));
    terrainEditToggle.textContent = enabled ? "Finish terrain editing" : "Edit land and sea";
    viewport.classList.toggle("is-terrain-editing", enabled);
    terrainEditMessage.textContent = enabled
      ? `Painting ${terrainBrush}. Right-click or right-drag across hexes.`
      : "Select Edit land and sea, then right-click or right-drag across hexes.";
    recordEvent(enabled ? "Terrain editing enabled." : "Terrain editing finished.");
  }

  function setTerrainBrush(brush) {
    terrainBrush = brush;
    terrainBrushLand.setAttribute("aria-pressed", String(brush === "land"));
    terrainBrushSea.setAttribute("aria-pressed", String(brush === "sea"));
    if (terrainMode) terrainEditMessage.textContent = `Painting ${brush}. Right-click or right-drag across hexes.`;
  }

  function paintTerrain(key) {
    if (!terrainMode || isAnimating || !tileElements.has(key)) return;
    const isLand = terrainBrush === "land";
    const wasLand = landCells.has(key);
    if (isLand) landCells.add(key);
    else landCells.delete(key);
    const { column, row } = parseCellKey(key);
    landMask[row * COLUMNS + column] = Number(isLand);
    if (wasLand !== isLand) lineOfFireCache.clear();
    const mapKey = Object.keys(MAPS).find((name) => MAPS[name] === activeMap);
    if (!terrainEdits.has(mapKey)) terrainEdits.set(mapKey, new Map());
    if (!paintedTerrainCells.has(mapKey)) paintedTerrainCells.set(mapKey, new Set());
    paintedTerrainCells.get(mapKey).add(key);
    if (baseLandCells.has(key) === isLand) terrainEdits.get(mapKey).delete(key);
    else terrainEdits.get(mapKey).set(key, isLand);
    const tile = tileElements.get(key);
    tile.classList.toggle("land-hex", isLand);
    tile.classList.toggle("sea-hex", !isLand);
    tile.classList.add("terrain-painted");
    tile.classList.toggle("terrain-edited-land", isLand && terrainEdits.get(mapKey).has(key));
    tile.classList.toggle("terrain-edited-sea", !isLand && terrainEdits.get(mapKey).has(key));
    if (isLand) tile.setAttribute("aria-disabled", "true");
    else tile.removeAttribute("aria-disabled");
    tile.setAttribute("aria-label", `${coordinateLabel(column, row)} · ${isLand ? "land" : "sea"}`);
    terrainCodeOutput.value = "";
    if (wasLand !== isLand) {
      updateShore(tile, column, row);
      for (const neighbor of getNeighbors(column, row)) {
        updateShore(tileElements.get(cellKey(neighbor.column, neighbor.row)), neighbor.column, neighbor.row);
      }
      recordEvent(`${coordinateLabel(column, row)} changed to ${terrainBrush}.`);
    }
  }

  function exportTerrainCode() {
    const mapKey = Object.keys(MAPS).find((name) => MAPS[name] === activeMap);
    const edits = [...(terrainEdits.get(mapKey) || [])].sort(([a], [b]) => a.localeCompare(b))
      .map(([key, isLand]) => { const { column, row } = parseCellKey(key); return [column, row, isLand ? 1 : 0]; });
    const payload = { v: 1, map: mapKey, columns: COLUMNS, rows: ROWS, edits };
    terrainCodeOutput.value = `NC-T1:${btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
    terrainEditMessage.textContent = `Generated ${activeMap.name} terrain code with ${edits.length} changed hexes. Paste it into our chat.`;
  }

  function exportSetup() {
    if (!setupMode || isAnimating) return;
    const key = Object.keys(MAPS).find((mapKey) => MAPS[mapKey] === activeMap);
    const units = shipTypes.filter((ship) => ship.health > 0).map((ship) => ({
      template: ship.templateId || ship.code, team: ship.team,
      column: ship.column, row: ship.row, heading: ship.heading
    }));
    setupCodeOutput.value = `NC1:${btoa(JSON.stringify({ v: 1, map: key, units })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
    setupMessage.textContent = `Layout code generated for ${units.length} units. Copy it to save this setup.`;
  }

  async function importSetup() {
    if (isAnimating || !developerMode) return;
    try {
      const code = setupCodeInput.value.trim();
      if (code.length > 20000 || !/^NC1:[A-Za-z0-9_-]+$/.test(code)) throw new Error("Invalid layout code.");
      const encoded = code.slice(4).replace(/-/g, "+").replace(/_/g, "/");
      const layout = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "=")));
      const spec = MAPS[layout.map];
      if (layout.v !== 1 || !spec || !Array.isArray(layout.units) || layout.units.length > 150) throw new Error("Unsupported map or layout.");
      const positions = new Set();
      for (const unit of layout.units) {
        if (!unitTemplates.has(unit.template) || !["friendly", "enemy"].includes(unit.team) ||
            !Number.isInteger(unit.column) || unit.column < 0 || unit.column >= spec.columns ||
            !Number.isInteger(unit.row) || unit.row < 0 || unit.row >= spec.rows ||
            !Number.isFinite(unit.heading)) throw new Error("Layout contains an invalid unit.");
        const key = cellKey(unit.column, unit.row);
        if (positions.has(key)) throw new Error("Layout contains overlapping units.");
        positions.add(key);
      }
      if (!await changeMap(layout.map)) throw new Error("Map could not be loaded.");
      mapSelector.value = layout.map;
      for (const entry of layout.units) {
        const template = unitTemplates.get(entry.template);
        const unit = createUnitState({ ...template, templateId: entry.template, column: entry.column, row: entry.row },
          `${entry.team}-${template.code}-${++unitSequence}`, entry.team);
        unit.heading = entry.heading;
        shipTypes.push(unit);
        renderUnit(unit);
      }
      updateDetection();
      renderDeveloperLists();
      setSetupMode(true);
      setupMessage.textContent = `Imported ${layout.units.length} units on ${spec.name}.`;
      recordEvent(`Imported a setup with ${layout.units.length} ships.`);
    } catch (error) {
      setupMessage.textContent = error.message;
    }
  }

  function deleteUnit(id) {
    if (!developerMode) return;
    const index = shipTypes.findIndex((ship) => ship.id === id);
    if (index < 0 || isAnimating) return;
    const removed = shipTypes[index];
    if (selectedUnit?.id === id) deselectUnit();
    unitElements.get(id)?.remove();
    unitElements.delete(id);
    shipTypes.splice(index, 1);
    recordEvent(`${removed.team} ${removed.label} removed from ${coordinateLabel(removed.column, removed.row)}.`);
    refreshDeathMarkerVisibility();
    updateDetection();
    renderDeveloperLists();
    if (placementOrder) showPlacementArea();
    else if (selectedUnit && mode === "move") showMovementArea(selectedUnit);
  }

  function positionMarker(marker, column, row) {
    const center = cellCenter(column, row);
    positionMarkerAtPoint(marker, center);
  }

  function positionMarkerAtPoint(marker, point) {
    marker.style.left = `${point.x}px`;
    marker.style.top = `${point.y}px`;
  }

  function neighborPositions(column, row) {
    const diagonalRows = column % 2 ? [row, row + 1] : [row - 1, row];
    return [
      { column, row: row - 1 }, { column, row: row + 1 },
      { column: column - 1, row: diagonalRows[0] }, { column: column - 1, row: diagonalRows[1] },
      { column: column + 1, row: diagonalRows[0] }, { column: column + 1, row: diagonalRows[1] }
    ];
  }

  function insideMap(cell) {
    return cell.column >= 0 && cell.column < COLUMNS && cell.row >= 0 && cell.row < ROWS;
  }

  function getNeighbors(column, row) {
    return neighborPositions(column, row).filter(insideMap);
  }

  function occupiedCells(exceptId, units = shipTypes) {
    return new Set(units.filter((ship) => ship.id !== exceptId && ship.health > 0).map((ship) => cellKey(ship.column, ship.row)));
  }

  function movementObstacles(ship, units) {
    const occupied = occupiedCells(ship.id, units);
    const enemies = occupiedCells(ship.id, units.filter(unit => unit.team !== ship.team));
    return { occupied, enemies };
  }

  function navigationLegClear(from, to, enemies) {
    const start = cellCenter(from.column, from.row);
    const end = cellCenter(to.column, to.row);
    if (lineCrossesLand(start, end)) return false;
    const samples = Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / 12);
    for (let step = 1; step <= samples; step++) {
      const point = torpedoGeometry.interpolate(start, end, step / samples);
      const cell = torpedoGeometry.cellAt(point);
      if (enemies.has(cellKey(cell.column, cell.row))) return false;
    }
    return true;
  }

  function rudderPointClear(point, enemies) {
    const cell = torpedoGeometry.cellAt(point);
    return insideMap(cell) && !pointIntersectsLand(point) && !enemies.has(cellKey(cell.column, cell.row));
  }

  function calculateReachable(ship, known = shipTypes.filter(unit => developerMode || visibleToTeam(unit, ship.team))) {
    const { occupied, enemies } = movementObstacles(ship, known);
    const candidates = [...calculateRadius(ship, ship.movementRange)]
      .filter(key => !landCells.has(key) && !enemies.has(key)).map(parseCellKey);
    const canEnd = cell => insideMap(cell) && !occupied.has(cellKey(cell.column, cell.row));
    const checked = new Map();
    const courses = planCourses(ship, candidates, {
      distance: hexDistance, bearing: courseBearing, canEnd,
      isClear(from, to) {
        const key = `${cellKey(from.column, from.row)}>${cellKey(to.column, to.row)}`;
        if (!checked.has(key)) checked.set(key, navigationLegClear(from, to, enemies));
        return checked.get(key);
      }
    });
    const rudderOptions = {
      center: torpedoGeometry.center, cellAt: torpedoGeometry.cellAt, canEnd,
      isClear: point => rudderPointClear(point, enemies),
      size: unitTypeByCode.get(ship.code).size
    };
    // Prefer ordinary courses except when they use nearly all of the turn allowance.
    const rudderCandidates = candidates.filter(cell => (courses.get(cellKey(cell.column, cell.row))?.remaining ?? 0) < 15);
    const rudderCourses = ship.label === "USS New Orleans" ? planNewOrleansRudderCourses(ship, rudderOptions)
      : planFullRudderCourses(ship, rudderCandidates, rudderOptions);
    rudderCourses.forEach((course, key) => courses.set(key, course));
    return courses;
  }

  function stationaryCourse(ship) {
    return { cell: ship, path: [], heading: ship.heading };
  }

  function unobstructedCourse(ship, course) {
    const { occupied, enemies } = movementObstacles(ship, shipTypes);
    if (course.curve) {
      return !occupied.has(cellKey(course.cell.column, course.cell.row)) &&
        course.curve.every(point => rudderPointClear(point, enemies))
        ? course : { ...stationaryCourse(ship), blockedRudder: true };
    }
    let cell = ship, lastStop = stationaryCourse(ship), stopAfter = 0;
    const path = [];
    for (const key of course.path) {
      const next = parseCellKey(key);
      if (!navigationLegClear(cell, next, enemies)) break;
      if (!occupied.has(key)) {
        lastStop = { cell: next, heading: courseBearing(cell, next) };
        stopAfter = path.length + 1;
      }
      cell = next;
      path.push(key);
    }
    return { ...lastStop, path: path.slice(0, stopAfter) };
  }

  function calculateRadius(shipType, radius) {
    const startKey = cellKey(shipType.column, shipType.row);
    const distance = new Map([[startKey, 0]]);
    const queue = [startKey];
    for (let index = 0; index < queue.length; index += 1) {
      const currentKey = queue[index];
      const currentDistance = distance.get(currentKey);
      if (currentDistance >= radius) continue;
      const current = parseCellKey(currentKey);
      getNeighbors(current.column, current.row).forEach((neighbor) => {
        const key = cellKey(neighbor.column, neighbor.row);
        if (distance.has(key)) return;
        distance.set(key, currentDistance + 1);
        queue.push(key);
      });
    }
    distance.delete(startKey);
    return new Set(distance.keys());
  }

  function turretGroupsForHeading(shipType, targetKey, heading) {
    const bearing = bearingBetween(shipType, parseCellKey(targetKey));
    const relativeAngle = ((bearing - heading) % 360 + 540) % 360 - 180;
    const offBow = Math.abs(relativeAngle);
    const groups = shipType.salvoPattern || [shipType.shellCount];
    return groups.map((shells, index) => {
      const position = shipType.turretPositions?.[index] || "all-around";
      // FFA is the bow blind sector for aft turrets; BFA is the stern blind sector for forward turrets.
      const ready = position === "forward" ? offBow < 180 - shipType.backwardFiringAngle
        : position === "aft" ? offBow > shipType.forwardFiringAngle : true;
      return { index, shells, position, ready };
    });
  }

  function updateTurretIndicators(targetKey) {
    if (!selectedUnit || !targetKey) {
      detailTurrets.hidden = true;
      return;
    }
    const groups = turretGroupsForHeading(selectedUnit, targetKey, selectedUnit.heading);
    const readyShells = groups.reduce((sum, group) => sum + (group.ready ? group.shells : 0), 0);
    detailTurretCount.textContent = `${readyShells} / ${selectedUnit.shellCount} shells`;
    detailTurretCircles.replaceChildren(...groups.map((group) => {
      const circle = document.createElement("span");
      circle.className = `unit-turret-circle ${group.ready ? "is-ready" : "is-blocked"}`;
      circle.title = `Turret ${group.index + 1} · ${group.position} · ${group.ready ? "on target" : "blocked"}`;
      circle.setAttribute("role", "img");
      circle.setAttribute("aria-label", circle.title);
      return circle;
    }));
    detailTurrets.hidden = false;
  }

  function highlightTile(key, className, options = {}) {
    const tile = tileElements.get(key);
    if (!tile) return;
    tile.classList.add(className);
    highlightedTiles.add(tile);
    if (options.distance != null) tile.dataset.distance = String(options.distance);
    if (options.focusable) tile.tabIndex = 0;
  }

  function clearTacticalHighlights() {
    updateTurretIndicators();
    clearTorpedoPreview();
    highlightedTiles.forEach((tile) => {
      tile.classList.remove("is-reachable", "is-unit-selected", "is-route", "is-attackable", "is-torpedoable", "is-placement", "is-facing-option");
      delete tile.dataset.distance;
      tile.tabIndex = -1;
    });
    highlightedTiles.clear();
  }

  function markSelectedOrigin(shipType) {
    highlightTile(cellKey(shipType.column, shipType.row), "is-unit-selected");
  }

  function showMovementArea(shipType) {
    restoreCommittedFacing();
    clearTacticalHighlights();
    attackCells.clear();
    mode = "move";
    markSelectedOrigin(shipType);
    reachableState = shipType.moved ? null : calculateReachable(shipType);
    if (!reachableState) return;
    reachableState.forEach((course, key) => {
      highlightTile(key, "is-reachable", { distance: course.curve ? hexDistance(shipType, course.cell) : course.distance, focusable: true });
    });
  }

  function showAttackArea(shipType, useRemaining = false) {
    restoreCommittedFacing();
    clearTacticalHighlights();
    reachableState = null;
    mode = useRemaining ? "salvo-skill" : "attack";
    markSelectedOrigin(shipType);
    attackCells = new Set([...calculateRadius(shipType, shipType.gunRange)].filter((key) => canTargetWithGuns(shipType, key)));
    attackCells.forEach((key) => {
      highlightTile(key, "is-attackable", { focusable: true });
    });
  }

  function showTorpedoArea(shipType) {
    restoreCommittedFacing();
    clearTacticalHighlights();
    reachableState = null;
    mode = "torpedo";
    markSelectedOrigin(shipType);
    attackCells = new Set([...calculateRadius(shipType, shipType.torpedoRange)].filter((key) => canTargetWithTorpedoes(shipType, key)));
    attackCells.forEach((key) => {
      highlightTile(key, "is-torpedoable", { focusable: true });
    });
  }

  function canTargetWithGuns(ship, key) {
    return !targetIsFriendly(key, ship) && !lineOfFireBlocked(ship, key) &&
      turretGroupsForHeading(ship, key, ship.heading).some(group => group.ready);
  }

  function canTargetWithTorpedoes(ship, key) {
    const cell = parseCellKey(key);
    return hexDistance(ship, cell) === ship.torpedoRange && !targetIsFriendly(key, ship) &&
      torpedoBearingAllowed(ship.code, ship.heading, bearingBetween(ship, cell)) && Boolean(torpedoSpread(ship, key));
  }

  function torpedoSpread(ship, key) {
    const target = parseCellKey(key);
    return torpedoGeometry.spread(ship, target, getNeighbors(target.column, target.row), ship.torpedoCount);
  }

  function clearTorpedoPreview() {
    torpedoPreviewTiles.forEach((tile) => tile.classList.remove("is-torpedo-preview"));
    torpedoPreviewTiles.clear();
  }

  function previewTorpedoSpread(key) {
    clearTorpedoPreview();
    if (mode !== "torpedo" || !selectedUnit || !attackCells.has(key)) return;
    const spread = torpedoSpread(selectedUnit, key);
    if (!spread) return;
    spread.tiles.forEach((cell) => {
      const tile = tileElements.get(cellKey(cell.column, cell.row));
      tile.classList.add("is-torpedo-preview");
      torpedoPreviewTiles.add(tile);
    });
  }

  function updateDetailPortrait(shipName) {
    const profile = profilesByName.get(shipName);
    const artwork = window.NAVAL_PORTRAITS.imageFor(profile);
    if (detailPortrait.dataset.shipName === shipName && detailPortrait.dataset.artwork === (artwork || "")) return;
    detailPortrait.dataset.shipName = shipName;
    detailPortrait.dataset.artwork = artwork || "";
    detailPortrait.replaceChildren();
    detailPortrait.style.setProperty("--accent-rgb", profile?.rgb || "135, 182, 210");
    if (artwork) {
      const image = document.createElement("img");
      image.className = "ship-art detail-ship-art";
      image.src = artwork;
      image.alt = `${shipName} portrait`;
      detailPortrait.appendChild(image);
    } else {
      const placeholder = document.createElement("span");
      placeholder.className = "empty-profile-mark";
      placeholder.setAttribute("role", "img");
      placeholder.setAttribute("aria-label", `${shipName} portrait pending`);
      detailPortrait.appendChild(placeholder);
    }
  }

  window.addEventListener(window.NAVAL_PORTRAITS.changeEvent, () => {
    if (!detailPanel.hidden) updateDetailPortrait(detailName.textContent);
  });

  function updateDetailPanel(shipType, status = "Awaiting orders") {
    skillRules.syncSalvoAllowance(shipType);
    const canAttack = ATTACK_CODES.has(shipType.code);
    const canTorpedo = TORPEDO_CODES.has(shipType.code);
    detailPanel.querySelectorAll('[data-requires="guns"]').forEach((row) => { row.hidden = !canAttack; });
    detailPanel.querySelectorAll('[data-requires="torpedoes"]').forEach((row) => { row.hidden = !canTorpedo; });
    detailCode.textContent = shipType.code;
    detailName.textContent = shipType.label;
    updateDetailPortrait(shipType.label);
    detailCategory.textContent = unitTypeByCode.get(shipType.code).label;
    detailHealth.textContent = `${shipType.health} / ${shipType.maxHealth}`;
    detailAmmo.textContent = canAttack ? `${shipType.shellType} loaded${shipType.gunReloadPending ? " · reloading" : ""}` : "Unavailable";
    detailSalvo.textContent = canAttack ? `${shipType.shellType} · ${shipType.shellCount} shells · ${loadedAlpha(shipType)} alpha each` : "Unavailable";
    detailLastSalvo.textContent = shipType.lastSalvo ? summarizeSalvo(shipType.lastSalvo) : "—";
    detailTorpedo.textContent = canTorpedo
      ? (shipType.torpedoReloadRemaining > 0
        ? `Reloading · ${shipType.torpedoReloadRemaining} turn${shipType.torpedoReloadRemaining === 1 ? "" : "s"}`
        : shipType.torpedoed ? "Spent" : `Ready · ${shipType.torpedoRange} tiles`)
      : "Unavailable";
    if (canTorpedo) {
      document.querySelector("#unit-detail-torpedo-launch").textContent = `${shipType.torpedoCount} torpedoes · ${shipType.torpedoAlphaDamage} alpha each`;
      document.querySelector("#unit-detail-torpedo-travel").textContent = `N = ${shipType.torpedoTravelN} · ${shipType.torpedoRange / shipType.torpedoTravelN} hexes per enemy phase`;
      document.querySelector("#unit-detail-torpedo-concealment").textContent = `${shipType.torpedoConcealmentRange} hexes`;
    }
    // An opposing contact exposes ship characteristics, not its private action state.
    const privateState = developerMode || shipType.team === battleFlow.viewTeam;
    if (!privateState) {
      detailTorpedo.textContent = `${shipType.torpedoRange} tiles`;
      detailSalvo.textContent = `${shipType.shellCount} shells · AP ${shipType.alphaDamage} / HE ${shipType.heAlphaDamage} alpha`;
    }
    detailSalvo.previousElementSibling.textContent = privateState ? "Loaded salvo" : "Salvo";
    [detailAmmo, detailLastSalvo].forEach((field) => { field.parentElement.hidden = !canAttack || !privateState; });
    const canOrder = battleFlow.canControl(shipType);
    gunOrderButton.hidden = !canAttack || !canOrder;
    gunOrderButton.disabled = !gunsReady(shipType);
    torpedoOrderButton.hidden = !canTorpedo || !canOrder;
    torpedoOrderButton.disabled = !torpedoesReady(shipType);
    turnInPlaceButton.hidden = !canOrder || isAnimating || shipType !== selectedUnit || shipType.moved ||
      !reachableState || reachableState.size > 0;
    gunOrderButton.parentElement.hidden = !canOrder || (!canAttack && !canTorpedo && turnInPlaceButton.hidden);
    refreshSkillButton();
    detailStatus.textContent = status;
    detailInstruction.textContent = mode === "attack" || mode === "salvo-skill"
      ? (mode === "salvo-skill" ? "Select an enemy in red range to fire every remaining salvo at it." : "Select a red hex to fire the ship's guns.")
      : mode === "torpedo"
        ? "Hover over a cyan maximum-range hex to preview the three-hex spread. Select it to launch; torpedoes advance when the enemy phase ends."
        : developerMode ? "Select a highlighted course and confirm the arrival heading. Right-click to test a heading."
          : "Select a highlighted course, then confirm the arrival heading.";
    detailPanel.hidden = false;
  }

  function updateSkillUses(button, usesLeft) {
    let counter = button.querySelector(".skill-uses");
    if (button.hidden || !Number.isFinite(usesLeft)) {
      counter?.remove();
      return;
    }
    if (!counter) {
      counter = document.createElement("span");
      counter.className = "skill-uses";
      counter.setAttribute("aria-hidden", "true");
      button.appendChild(counter);
    }
    counter.textContent = String(usesLeft);
  }

  function updateSkillCooldown(button, cooldown) {
    if (cooldown > 0) button.dataset.cooldown = String(cooldown);
    else delete button.dataset.cooldown;
  }

  function refreshSkillButton() {
    clearAmmoConfirmation();
    const controlsShip = battleFlow.canControl(selectedUnit);
    const canControl = controlsShip && !isAnimating;
    const skillShip = controlsShip ? selectedUnit : null;
    const showGunControls = controlsShip && ATTACK_CODES.has(selectedUnit.code);
    const ready = showGunControls && canControl && gunsReady(selectedUnit);
    const salvoSkillActive = showGunControls &&
      (firingRemainingSalvos || mode === "salvo-skill");
    fireRemainingButton.hidden = !showGunControls;
    fireRemainingButton.disabled = !ready;
    fireRemainingButton.classList.toggle("is-active", salvoSkillActive);
    fireRemainingButton.setAttribute("aria-pressed", String(Boolean(salvoSkillActive)));
    updateSkillCooldown(fireRemainingButton, showGunControls && selectedUnit.gunReloadPending ? 1 : 0);
    fireRemainingButton.title = showGunControls
      ? `Fire remaining salvos (E) · ${selectedUnit.gunAttacksRemaining} salvos left${selectedUnit.gunReloadPending ? " · Guns reloading" : ""}`
      : "Fire remaining salvos (E)";
    [apButton, heButton].forEach((button) => {
      const available = showGunControls && canControl;
      const current = available && selectedUnit.shellType === button.dataset.ammo;
      button.hidden = !showGunControls;
      button.disabled = !available;
      button.classList.toggle("is-loaded", current);
      button.setAttribute("aria-pressed", String(Boolean(current)));
    });
    consumableButtons.forEach((button) => {
      const id = button.dataset.consumable, skill = skillRules.definitions[id];
      button.hidden = !skillRules.hasSkill(skillShip, id);
      button.disabled = !canControl || !skillRules.canActivate(skillShip, id, battleFlow.phaseIndex);
      const usesLeft = skillRules.usesRemaining(skillShip, id);
      updateSkillUses(button, usesLeft);
      const phaseIndex = battleFlow.phaseIndex;
      const damageControl = id === skillRules.DAMAGE_CONTROL ? skillRules.damageControlStatus(skillShip, phaseIndex) : null;
      const repair = id === skillRules.REPAIR_PARTY ? skillRules.repairPartyStatus(skillShip, phaseIndex) : null;
      const cooldown = damageControl?.cooldown ?? repair?.cooldown ?? skillRules.cooldownRemaining(skillShip, id);
      updateSkillCooldown(button, !button.hidden && usesLeft > 0 ? cooldown : 0);
      if (id === skillRules.DAMAGE_CONTROL) {
        const { protection } = damageControl;
        if (protection) button.dataset.protection = protection;
        else delete button.dataset.protection;
        button.setAttribute("aria-pressed", String(Boolean(protection)));
        button.title = skillShip ? `${skill.name} (R) · ${skillStatus(skillShip, id)}` : `${skill.name} (R)`;
        return;
      }
      const active = repair?.active ?? (skillRules.turnsRemaining(skillShip, id) > 0);
      button.classList.toggle("is-loaded", active);
      button.setAttribute("aria-pressed", String(active));
      button.title = `${skill.name} (${skill.hotkey.toUpperCase()})${button.hidden ? "" : ` · ${skillStatus(skillShip, id)}`}`;
    });
  }

  function skillStatus(ship, id) {
    if (id === skillRules.DAMAGE_CONTROL) {
      const { protection, cooldown } = skillRules.damageControlStatus(ship, battleFlow.phaseIndex);
      if (protection === "active") return "Protected this phase";
      if (protection === "pending") return "Protection starts next enemy phase";
      if (cooldown) return `Cooldown remaining · ${cooldown}`;
      return ship.fires.length ? "Ready" : "No active negative effects";
    }
    if (id === skillRules.REPAIR_PARTY) {
      const { active, cooldown } = skillRules.repairPartyStatus(ship, battleFlow.phaseIndex);
      const uses = skillRules.usesRemaining(ship, id);
      const { charges } = skillRules.repairPartyConfig(ship);
      const state = active ? "Active · heals at phase end"
        : cooldown ? `Cooldown remaining · ${cooldown}`
        : !uses ? "No uses remaining" : ship.health >= ship.maxHealth ? "Hull at full HP" : "Ready";
      return `${state} · ${uses}/${charges} uses left`;
    }
    const skill = skillRules.definitions[id];
    const remaining = skillRules.turnsRemaining(ship, id), cooldown = skillRules.cooldownRemaining(ship, id);
    const uses = skillRules.usesRemaining(ship, id);
    return `${remaining ? `Active · ${remaining} remaining`
      : cooldown ? `Cooldown remaining · ${cooldown}` : uses ? "Ready" : "No uses remaining"} · ${uses}/${skill.charges} uses left`;
  }

  function activateConsumable(id) {
    if (!battleFlow.canControl(selectedUnit) || isAnimating || !skillRules.activate(selectedUnit, id, battleFlow.phaseIndex)) return;
    const skill = skillRules.definitions[id];
    if (id === "surveillance-radar") animateRadarSweep(selectedUnit, skill.range);
    const status = id === skillRules.DAMAGE_CONTROL ? "Fires extinguished" : `${skill.name} active`;
    updateDetection();
    refreshUnitDisplay(selectedUnit);
    updateDetailPanel(selectedUnit, status);
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const button = consumableButtons.find((entry) => entry.dataset.consumable === id);
      button?.animate([
        { boxShadow: "0 0 0 2px rgba(91, 215, 143, 0.88), inset 0 0 18px rgba(91, 215, 143, 0.7)" },
        { boxShadow: "0 0 0 5px transparent, inset 0 0 18px transparent" }
      ], { duration: 460, easing: "ease-out" });
    }
    unitReadout.textContent = `${selectedUnit.label} · ${status}`;
    recordEvent(`${selectedUnit.label} activated ${skill.name}.`, [], [selectedUnit.team]);
  }

  function animateRadarSweep(ship, range) {
    const svgNS = "http://www.w3.org/2000/svg";
    const sweep = document.createElementNS(svgNS, "svg");
    const center = cellCenter(ship.column, ship.row);
    const radius = range * HEX_HEIGHT;
    const factionColor = getComputedStyle(map).getPropertyValue(ship.team === "enemy"
      ? "--enemy-unit-color" : "--friendly-unit-color").trim();
    const color = factionColor || (ship.team === "enemy" ? "#ed625a" : "#79d99a");
    sweep.setAttribute("class", `radar-sweep team-${ship.team}`);
    sweep.setAttribute("aria-hidden", "true");
    sweep.setAttribute("viewBox", `${-radius} ${-radius} ${radius * 2} ${radius * 2}`);
    sweep.dataset.ownerId = ship.id;
    // Inline positioning and ordinary SVG colors keep the sweep visible with older cached stylesheets.
    Object.assign(sweep.style, {
      position: "absolute", left: `${center.x}px`, top: `${center.y}px`,
      width: `${radius * 2}px`, height: `${radius * 2}px`,
      transform: "translate(-50%, -50%)", pointerEvents: "none", zIndex: "9", overflow: "visible"
    });
    function shape(tag, attributes, parent = sweep) {
      const element = document.createElementNS(svgNS, tag);
      Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, String(value)));
      parent.appendChild(element);
      return element;
    }
    for (const fraction of [1 / 3, 2 / 3, 1]) {
      shape("circle", { cx: 0, cy: 0, r: radius * fraction, fill: "none", stroke: color,
        "stroke-opacity": fraction === 1 ? 0.7 : 0.3, "stroke-width": fraction === 1 ? 2 : 1,
        "vector-effect": "non-scaling-stroke" });
    }
    const beam = shape("g", { class: "radar-sweep-beam" });
    for (let index = 0; index < 30; index += 1) {
      const start = (-75 + index * 2.5) * Math.PI / 180;
      const end = (-75 + (index + 1) * 2.5) * Math.PI / 180;
      shape("path", {
        d: `M 0 0 L ${Math.cos(start) * radius} ${Math.sin(start) * radius} A ${radius} ${radius} 0 0 1 ${Math.cos(end) * radius} ${Math.sin(end) * radius} Z`,
        fill: color, "fill-opacity": 0.035 + 0.4 * (index / 29) ** 2
      }, beam);
    }
    shape("line", { x1: 0, y1: 0, x2: radius, y2: 0, stroke: color, "stroke-width": 3,
      "stroke-linecap": "round", "vector-effect": "non-scaling-stroke" }, beam);
    map.appendChild(sweep);
    let startedAt = null;
    function frame(now) {
      if (!sweep.isConnected) return;
      if (startedAt === null) startedAt = now;
      const elapsed = now - startedAt;
      // Rotate in SVG coordinates without relying on CSS gradients or transform origins.
      beam.setAttribute("transform", `rotate(${Math.min(1, elapsed / 1600) * 360})`);
      sweep.style.opacity = String(Math.min(1, elapsed / 80, Math.max(0, (1800 - elapsed) / 200)));
      if (elapsed < 1800) requestAnimationFrame(frame);
      else sweep.remove();
    }
    requestAnimationFrame(frame);
  }

  function clearAmmoConfirmation() {
    if (!pendingAmmo) return;
    clearTimeout(ammoConfirmTimer);
    pendingAmmo.button.classList.remove("is-pending");
    pendingAmmo = null;
  }

  function confirmAmmoShortcut(button, key) {
    if (button.disabled) {
      clearAmmoConfirmation();
      return;
    }
    const confirmed = pendingAmmo?.button === button && performance.now() <= pendingAmmo.deadline;
    clearAmmoConfirmation();
    if (confirmed) {
      button.click();
      return;
    }
    playEffect(SOUND_PATHS.controlClick, 0.26);
    const type = button.dataset.ammo;
    if (selectedUnit.shellType === type) return;
    pendingAmmo = { button, deadline: performance.now() + AMMO_CONFIRM_MS };
    button.classList.add("is-pending");
    unitReadout.textContent = `Press ${key} again to load ${type} shells`;
    ammoConfirmTimer = setTimeout(clearAmmoConfirmation, AMMO_CONFIRM_MS);
  }

  function loadAmmunition(type) {
    if (!battleFlow.canControl(selectedUnit) || !ATTACK_CODES.has(selectedUnit.code) ||
        isAnimating || selectedUnit.shellType === type) return;
    switchAmmo(selectedUnit, type);
    playRandomReloaded();
    showMovementArea(selectedUnit);
    refreshUnitDisplay(selectedUnit);
    updateDetailPanel(selectedUnit, `${type} selected · guns reload next turn`);
    unitReadout.textContent = `${selectedUnit.code} · ${type} selected · reloading`;
  }

  function switchAmmo(ship, type) {
    ship.shellType = type;
    ship.gunReloadPending = true;
    recordEvent(`${ship.label} switched to ${type}; guns reload next turn.`, [], [ship.team]);
  }

  function setShipHeading(ship, heading, commit = true) {
    const marker = unitElements.get(ship.id);
    const current = Number(marker.dataset.heading || ship.heading);
    const angle = current + turnAngle(current, heading);
    marker.dataset.heading = String(angle);
    marker.style.setProperty("--heading", `${angle}deg`);
    if (commit) ship.heading = angle;
  }

  function waitForHullTurn(marker) {
    const turns = marker.querySelector(".map-unit-icon").getAnimations()
      .filter(animation => animation.transitionProperty === "transform");
    return Promise.allSettled(turns.map(animation => animation.finished));
  }

  function restoreCommittedFacing() {
    clearTorpedoPreview();
    if (arrivalHeading) {
      setShipHeading(arrivalHeading.ship, arrivalHeading.ship.heading, false);
      return;
    }
    if (!selectedUnit || isAnimating) return;
    setShipHeading(selectedUnit, selectedUnit.heading, false);
    updateTurretIndicators();
  }

  function previewMovementFacing(key) {
    if (arrivalHeading) {
      const heading = arrivalHeading.options.get(key);
      if (heading !== undefined) setShipHeading(arrivalHeading.ship, heading, false);
      return;
    }
    if (!selectedUnit || isAnimating) return;
    if (mode === "torpedo") previewTorpedoSpread(key);
    else if (gunRangeOpen()) updateTurretIndicators(attackCells.has(key) ? key : null);
    else if (mode === "move" && reachableState?.has(key)) {
      const course = reachableState.get(key);
      setShipHeading(selectedUnit, course.curve ? selectedUnit.heading : course.heading, false);
    }
  }

  function handleTileRightClick(event, key) {
    event.preventDefault();
    if (terrainMode) {
      paintTerrain(key);
      return;
    }
    if (!developerMode || mode !== "move" || !battleFlow.canControl(selectedUnit) || isAnimating) return;
    const target = parseCellKey(key);
    const distance = hexDistance(selectedUnit, target);
    if (!distance || distance > selectedUnit.movementRange) return;
    setShipHeading(selectedUnit, courseBearing(selectedUnit, target));
    showMovementArea(selectedUnit);
    updateDetailPanel(selectedUnit, `Facing ${coordinateLabel(target.column, target.row)}`);
    recordEvent(`${selectedUnit.label} turned toward ${coordinateLabel(target.column, target.row)}.`, [selectedUnit]);
  }

  function issueRangedOrder(key) {
    if (!battleFlow.canControl(selectedUnit) || isAnimating || !attackCells.has(key)) return;
    if (mode === "torpedo") {
      fireTorpedoes(key);
      return;
    }
    if (!gunsReady(selectedUnit) || !canTargetWithGuns(selectedUnit, key)) return;
    const useRemaining = mode === "salvo-skill";
    if (useRemaining && !unitAt(key, selectedUnit.id)) return;
    const groups = turretGroupsForHeading(selectedUnit, key, selectedUnit.heading).filter(group => group.ready);
    fireVolley(key, useRemaining, groups);
  }

  function handleUnitClick(event, marker, shipType) {
    event.stopPropagation();
    if (terrainMode) return;
    if (setupMode) return;
    if (arrivalHeading) {
      handleTileClick(cellKey(shipType.column, shipType.row));
      return;
    }
    if (isAnimating) return;
    if (!unitIsVisible(shipType)) return;
    if (shipType.health <= 0) {
      if (marker.classList.contains("is-death-marker")) showSunkDetails(shipType);
      return;
    }
    const choosingTarget = mode === "attack" || mode === "salvo-skill" || mode === "torpedo";
    const sameTeam = selectedUnit?.team === shipType.team;
    if (choosingTarget && sameTeam && selectedUnit.id !== shipType.id) {
      selectUnit(marker, shipType);
      return;
    }
    const key = cellKey(shipType.column, shipType.row);
    if (choosingTarget && selectedUnit && !sameTeam && attackCells.has(key)) {
      issueRangedOrder(key);
      return;
    }
    if (choosingTarget && sameTeam) return;
    if (!battleFlow.canControl(shipType)) {
      if (inspectedEnemy?.id === shipType.id) deselectUnit();
      else inspectEnemy(marker, shipType);
      return;
    }
    if (selectedUnit?.id === shipType.id) {
      deselectUnit();
      return;
    }
    selectUnit(marker, shipType);
  }

  function selectUnit(marker, shipType) {
    if (isAnimating || !battleFlow.canControl(shipType) || !unitIsVisible(shipType)) return;
    placementOrder = null;
    restoreCommittedFacing();
    map.querySelectorAll(".map-unit.is-selected").forEach((unit) => unit.classList.remove("is-selected"));
    selectedUnit = shipType;
    inspectedEnemy = null;
    marker.classList.add("is-selected");
    updateConcealmentOutline(shipType);
    unitReadout.textContent = `${shipType.code} · ${shipType.label}`;
    showMovementArea(shipType);
    updateDetailPanel(shipType);
  }

  function inspectEnemy(marker, shipType) {
    if (!unitIsVisible(shipType)) return;
    deselectUnit();
    inspectedEnemy = shipType;
    marker.classList.add("is-selected");
    updateConcealmentOutline(shipType, true);
    updateDetailPanel(shipType, "Enemy contact");
    gunOrderButton.hidden = true;
    torpedoOrderButton.hidden = true;
    refreshSkillButton();
    detailInstruction.textContent = "Dashed ranges: white concealment, red guns, cyan torpedoes when equipped.";
    unitReadout.textContent = `${shipType.code} · ${shipType.label} · Enemy contact`;
  }

  function showSunkDetails(shipType) {
    if (!unitIsVisible(shipType)) return;
    deselectUnit();
    const marker = unitElements.get(shipType.id);
    marker?.classList.add("is-selected");
    updateDetailPanel(shipType, `Sunk on turn ${shipType.sunkTurn}`);
    detailTorpedo.textContent = "Unavailable";
    gunOrderButton.hidden = true;
    torpedoOrderButton.hidden = true;
    refreshSkillButton();
    detailInstruction.textContent = shipType.wreckTurnsRemaining > 0
      ? `Wreck remains for ${shipType.wreckTurnsRemaining} more turn${shipType.wreckTurnsRemaining === 1 ? "" : "s"}.`
      : "Death marker · this ship was sunk here.";
    unitReadout.textContent = `${shipType.team} ${shipType.code} · sunk at ${coordinateLabel(shipType.column, shipType.row)}`;
  }

  function beginAttackMode(event, marker, shipType) {
    event.preventDefault();
    event.stopPropagation();
    if (terrainMode) {
      paintTerrain(cellKey(shipType.column, shipType.row));
      return;
    }
    if (setupMode) return;
    if (isAnimating || shipType.health <= 0 || !unitIsVisible(shipType)) return;
    if (!battleFlow.canControl(shipType)) {
      if (inspectedEnemy?.id === shipType.id) deselectUnit();
      else inspectEnemy(marker, shipType);
      return;
    }
    const sameShip = selectedUnit?.id === shipType.id;
    const previousMode = sameShip ? mode : null;
    if (!sameShip) selectUnit(marker, shipType);
    const gunAvailable = gunsReady(shipType);
    if (torpedoesReady(shipType) && (!gunAvailable || previousMode === "attack" || previousMode === "salvo-skill")) {
      activateTorpedoMode();
    } else if (gunAvailable) {
      activateGunMode();
    } else {
      updateDetailPanel(shipType, "No ranged attacks available this turn");
    }
  }

  function gunRangeOpen() {
    return mode === "attack" || mode === "salvo-skill";
  }

  function activateGunMode() {
    if (!battleFlow.canControl(selectedUnit) || !gunsReady(selectedUnit) || isAnimating) return;
    const enteringGunRange = !gunRangeOpen();
    showAttackArea(selectedUnit);
    if (enteringGunRange) playRandomReloaded();
    unitReadout.textContent = `${selectedUnit.code} · Gun range`;
    updateDetailPanel(selectedUnit, "Select firing target");
  }

  function activateTorpedoMode() {
    if (!battleFlow.canControl(selectedUnit) || !torpedoesReady(selectedUnit) || isAnimating) return;
    showTorpedoArea(selectedUnit);
    unitReadout.textContent = `${selectedUnit.code} · Torpedo range`;
    updateDetailPanel(selectedUnit, "Select torpedo target");
  }

  function activateFireRemainingSkill() {
    if (!battleFlow.canControl(selectedUnit) || !gunsReady(selectedUnit) || isAnimating) return;
    const enteringGunRange = !gunRangeOpen();
    showAttackArea(selectedUnit, true);
    if (enteringGunRange) playRandomReloaded();
    unitReadout.textContent = `${selectedUnit.code} · Fire remaining salvos`;
    updateDetailPanel(selectedUnit, `Fire ${selectedUnit.gunAttacksRemaining} remaining salvo${selectedUnit.gunAttacksRemaining === 1 ? "" : "s"}`);
  }

  function deselectUnit() {
    if (isAnimating) return;
    placementOrder = null;
    restoreCommittedFacing();
    selectedUnit = null;
    inspectedEnemy = null;
    updateConcealmentOutline(null);
    reachableState = null;
    attackCells.clear();
    mode = null;
    refreshSkillButton();
    map.querySelectorAll(".map-unit.is-selected").forEach((unit) => unit.classList.remove("is-selected"));
    clearTacticalHighlights();
    detailPanel.hidden = true;
    unitReadout.textContent = "Select a ship-type marker";
  }

  function pointIntersectsLand(point, clearance = 18, ignoredKeys = null) {
    const approximateColumn = Math.round((point.x - HEX_WIDTH / 2) / COLUMN_STEP);
    // A point can overlap only the nearest column and its immediate neighbors.
    for (let column = Math.max(0, approximateColumn - 1); column <= Math.min(COLUMNS - 1, approximateColumn + 1); column += 1) {
      const approximateRow = Math.round((point.y - HEX_HEIGHT / 2 - (column % 2 ? HEX_HEIGHT / 2 : 0)) / HEX_HEIGHT);
      for (let row = Math.max(0, approximateRow - 1); row <= Math.min(ROWS - 1, approximateRow + 1); row += 1) {
        if (!landMask[row * COLUMNS + column] || ignoredKeys?.has(cellKey(column, row))) continue;
        const center = cellCenter(column, row);
        const x = Math.abs(point.x - center.x);
        const y = Math.abs(point.y - center.y);
        if (y > HEX_HEIGHT / 2 + clearance) continue;
        const slopedEdge = HEX_WIDTH / 2 + clearance - (HEX_WIDTH / 4 / (HEX_HEIGHT / 2)) * Math.max(0, y - clearance);
        if (x <= slopedEdge) return true;
      }
    }
    return false;
  }

  function lineCrossesLand(from, to, clearance = 18, ignoredKeys = null) {
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const samples = Math.max(2, Math.ceil(distance / 14));
    for (let index = 1; index < samples; index += 1) {
      const progress = index / samples;
      if (pointIntersectsLand({
        x: from.x + (to.x - from.x) * progress,
        y: from.y + (to.y - from.y) * progress
      }, clearance, ignoredKeys)) return true;
    }
    return false;
  }

  function lineOfFireBlocked(ship, targetKey) {
    const originKey = cellKey(ship.column, ship.row);
    let visibleFromOrigin = lineOfFireCache.get(originKey);
    if (!visibleFromOrigin) {
      if (lineOfFireCache.size >= 32) lineOfFireCache.delete(lineOfFireCache.keys().next().value);
      visibleFromOrigin = new Map();
      lineOfFireCache.set(originKey, visibleFromOrigin);
    }
    if (visibleFromOrigin.has(targetKey)) return visibleFromOrigin.get(targetKey);
    const target = parseCellKey(targetKey);
    const blocked = lineCrossesLand(cellCenter(ship.column, ship.row), cellCenter(target.column, target.row), 0,
      new Set([originKey, targetKey]));
    visibleFromOrigin.set(targetKey, blocked);
    return blocked;
  }

  function wait(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  }

  async function moveSelectedUnit(targetKey) {
    const ship = selectedUnit;
    if (!battleFlow.canControl(ship) || ship.moved || !reachableState || isAnimating) return;
    const planned = targetKey ? reachableState.get(targetKey) : reachableState.size ? null : stationaryCourse(ship);
    if (!planned) return;
    const course = unobstructedCourse(ship, planned);
    isAnimating = true;
    nextTurnButton.disabled = true;
    mode = null;
    try {
      if (course.path.length) await moveShip(ship, course, true);
      if (course.blockedRudder) completeMovement(ship, course.heading);
      else await confirmArrivalHeading(ship, course);
    } finally {
      isAnimating = false;
      nextTurnButton.disabled = false;
      showMovementArea(ship);
      updateConcealmentOutline(ship);
      const status = course.blockedRudder ? "Maneuver blocked" : "Movement complete";
      updateDetailPanel(ship, status);
      unitReadout.textContent = `${ship.code} · ${status}`;
    }
  }

  function completeMovement(ship, heading) {
    setShipHeading(ship, heading);
    ship.moved = true;
    refreshUnitDisplay(ship);
    recordEvent(`${ship.label} finished its maneuver on heading ${compassHeading(ship.heading)}.`, [ship]);
  }

  async function animateFullRudder(ship, marker, course) {
    const { curve, heading, distance } = course;
    if (unitIsVisible(ship) && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const icon = marker.querySelector(".map-unit-icon");
      const options = { duration: distance * 2.1, fill: "forwards" };
      const movement = marker.animate(curve.map(point => ({
        left: `${point.x}px`, top: `${point.y}px`, offset: point.distance / distance
      })), options);
      const rotation = icon.animate(curve.map(point => ({
        transform: `rotate(${point.heading}deg)`, offset: point.distance / distance
      })), options);
      movement.startTime = rotation.startTime = document.timeline.currentTime;
      await movement.finished;
      positionMarkerAtPoint(marker, curve.at(-1));
      setShipHeading(ship, heading);
      movement.cancel();
      rotation.cancel();
    } else {
      setShipHeading(ship, heading);
    }
  }

  async function moveShip(ship, course, playerOrder) {
    const marker = unitElements.get(ship.id);
    marker.dataset.lastRoute = course.curve ? "full-rudder" : course.path.length > 1 ? "detour" : "direct";
    marker.dataset.routeSegments = String(course.path.length);
    if (playerOrder) {
      clearTacticalHighlights();
      course.path.forEach(key => highlightTile(key, "is-route"));
      updateDetailPanel(ship, "Underway");
      unitReadout.textContent = `${ship.code} · Underway`;
    }
    marker.classList.add("is-moving");
    if (course.curve) {
      await animateFullRudder(ship, marker, course);
    } else {
      await animateNormalCourse(ship, marker, course);
    }
    const destination = course.cell;
    positionMarker(marker, destination.column, destination.row);
    ship.column = destination.column;
    ship.row = destination.row;
    updateDetection();
    refreshDeathMarkerVisibility();
    renderDeveloperLists();
    marker.classList.remove("is-moving");
  }

  async function animateNormalCourse(ship, marker, course) {
    let current = ship;
    for (const key of course.path) {
      const next = parseCellKey(key);
      const from = cellCenter(current.column, current.row);
      const to = cellCenter(next.column, next.row);
      const heading = courseBearing(current, next);
      setShipHeading(ship, heading);
      current = next;
      if (!unitIsVisible(ship)) continue;
      await waitForHullTurn(marker);
      const motion = marker.animate([
        { left: `${from.x}px`, top: `${from.y}px` },
        { left: `${to.x}px`, top: `${to.y}px` }
      ], {
        duration: Math.max(150, Math.hypot(to.x - from.x, to.y - from.y) * 1.05),
        easing: "linear",
        fill: "forwards"
      });
      await motion.finished;
      positionMarkerAtPoint(marker, to);
      motion.cancel();
    }
  }

  function createEffect(className, center) {
    const effect = document.createElement("span");
    effect.className = `combat-effect ${className}`;
    effect.style.left = `${center.x}px`;
    effect.style.top = `${center.y}px`;
    map.appendChild(effect);
    return effect;
  }

  function unitAt(key, exceptId, viewer = battleFlow.viewTeam) {
    return shipTypes.find((ship) => ship.id !== exceptId && ship.health > 0 && cellKey(ship.column, ship.row) === key &&
      (developerMode || visibleToTeam(ship, viewer)));
  }

  function targetIsFriendly(key, attacker) {
    return Boolean(attacker && shipTypes.some((target) => target.id !== attacker.id && target.health > 0 &&
      target.team === attacker.team && cellKey(target.column, target.row) === key));
  }

  function applyDamage(target, amount, attacker, fireZone) {
    const witnesses = target ? ["friendly", "enemy"].filter((team) => visibleToTeam(target, team)) : [];
    const damageDealt = combatRules.applyHullDamage(target, amount, attacker);
    if (!damageDealt) return 0;
    const oldAllowance = target.gunAttacksAllowance;
    skillRules.syncSalvoAllowance(target);
    if (target.health > 0 && target.gunAttacksAllowance > oldAllowance && skillRules.adrenalineActive(target)) {
      recordEvent(`${target.label}'s Adrenaline Rush activated: +1 salvo per turn.`, [], [target.team]);
    }
    if (target.health === 0) {
      target.fires = [];
      target.sunkTurn = battleFlow.turn;
      target.knownSunkTeams = witnesses;
      target.wreckClassification = unitTypeByCode.get(target.code)?.wreck || "Heavy";
      target.wreckTurnsRemaining = WRECK_TURNS[target.wreckClassification];
    }
    refreshUnitDisplay(target);
    updateDetection();
    renderDeveloperLists();
    if (selectedUnit?.id === target.id) {
      updateDetailPanel(target, target.health > 0 ? `Hit for ${damageDealt} damage` : "Unit destroyed");
    }
    if (fireZone) {
      recordEvent(`Fire at ${target.label}'s ${fireZone} dealt ${damageDealt} damage (${target.health}/${target.maxHealth} HP).`, [], witnesses);
    } else {
      recordEvent(`${attacker.label} dealt ${damageDealt} damage to ${target.label} (${target.health}/${target.maxHealth} HP).`, [attacker, target]);
    }
    if (target.health === 0) recordEvent(`${target.label} sunk at ${coordinateLabel(target.column, target.row)}.`, [], witnesses);
    return damageDealt;
  }

  function resolveSalvo(attacker, target, shellCount = attacker.shellCount) {
    const from = cellCenter(attacker.column, attacker.row);
    const to = cellCenter(target.column, target.row);
    const incomingBearing = Math.atan2(from.y - to.y, from.x - to.x) * 180 / Math.PI;
    return combatRules.resolveSalvo(attacker, target, {
      distance: hexDistance(attacker, target), incomingBearing, shellCount
    });
  }

  function summarizeSalvo(salvo) {
    const counts = salvo.shells.reduce((totals, shell) => {
      totals[shell.outcome] = (totals[shell.outcome] || 0) + 1;
      return totals;
    }, {});
    const labels = { citadel: "citadel", penetration: "pen", overpenetration: "overpen", "non-penetration": "non-pen", ricochet: "ricochet", miss: "miss" };
    const results = Object.entries(labels).filter(([outcome]) => counts[outcome]).map(([outcome, label]) => `${counts[outcome]} ${label}`);
    return `${salvo.damageDealt ?? 0} damage · ${results.join(", ")}`;
  }

  function showDamagePopup(center, amount) {
    showCombatPopup(center, amount > 0 ? `−${amount}` : "0");
  }

  function showCombatPopup(center, text) {
    const popup = createEffect("damage-popup", center);
    popup.textContent = text;
    popup.animate([
      { opacity: 0, transform: "translate(-50%, -50%) translateY(0) scale(.7)" },
      { opacity: 1, transform: "translate(-50%, -50%) translateY(-18px) scale(1.1)", offset: 0.25 },
      { opacity: 0, transform: "translate(-50%, -50%) translateY(-55px) scale(1)" }
    ], { duration: 1050, easing: "ease-out" }).finished.finally(() => popup.remove());
  }

  // [sideways, forward] offsets from the shell path, in unscaled map pixels.
  const SHELL_FORMATIONS = {
    2: [
      [[-23, 0], [23, 0]], [[0, 23], [0, -23]],
      [[-20, 18], [20, -18]], [[-20, -18], [20, 18]],
      [[-28, 8], [16, -8]], [[-16, -8], [28, 8]],
      [[-13, 23], [13, -23]]
    ],
    3: [
      [[-22, 8], [22, 8], [0, -26]], [[0, 26], [-22, -8], [22, -8]],
      [[-26, 0], [0, 0], [26, 0]], [[0, 26], [0, 0], [0, -26]],
      [[-23, 20], [0, 0], [23, -20]], [[-23, -20], [0, 0], [23, 20]],
      [[-24, 15], [4, 14], [18, -23]]
    ],
    4: [
      [[-24, 18], [24, 18], [-24, -18], [24, -18]],
      [[0, 30], [-27, 0], [27, 0], [0, -30]],
      [[-30, 24], [-10, 8], [10, -8], [30, -24]],
      [[-30, -24], [-10, -8], [10, 8], [30, 24]],
      [[-36, 0], [-12, 0], [12, 0], [36, 0]],
      [[0, 36], [0, 12], [0, -12], [0, -36]],
      [[-30, 18], [12, 18], [-12, -18], [30, -18]]
    ]
  };

  function turretShellFormation(groupSize, turretIndex, turretCount, formationDecks) {
    if (groupSize === 1) return [{ side: (turretIndex - (turretCount - 1) / 2) * 3, forward: 0 }];
    const jitter = (span) => (Math.random() - 0.5) * span;
    const configurations = SHELL_FORMATIONS[groupSize];
    if (configurations) {
      let deck = formationDecks.get(groupSize);
      if (!deck?.length) {
        // Each turret size draws from a shuffled deck before any layout repeats.
        deck = configurations.map((_, index) => index);
        for (let index = deck.length - 1; index > 0; index -= 1) {
          const swap = Math.floor(Math.random() * (index + 1));
          [deck[index], deck[swap]] = [deck[swap], deck[index]];
        }
        formationDecks.set(groupSize, deck);
      }
      return configurations[deck.pop()].map(([side, forward]) => ({
        side: side + jitter(3), forward: forward + jitter(3)
      }));
    }
    return Array.from({ length: groupSize }, (_, index) => ({
      side: (index - (groupSize - 1) / 2) * 18 + jitter(5), forward: jitter(10)
    }));
  }

  async function animateVolley(shipType, targetKey, firingGroups, preparedSalvo = null, pendingImpacts = null) {
    if (targetIsFriendly(targetKey, shipType)) return;
    const origin = cellCenter(shipType.column, shipType.row);
    const target = parseCellKey(targetKey);
    const destination = cellCenter(target.column, target.row);
    const travelX = destination.x - origin.x;
    const travelY = destination.y - origin.y;
    const travelLength = Math.max(1, Math.hypot(travelX, travelY));
    const forwardX = travelX / travelLength;
    const forwardY = travelY / travelLength;
    const sideX = -forwardY;
    const sideY = forwardX;
    const flightAngle = Math.atan2(travelY, travelX) * 180 / Math.PI;
    const navalTarget = unitAt(targetKey, shipType.id, shipType.team);
    const groups = firingGroups || (shipType.salvoPattern || [shipType.shellCount]).map((shells, index) => ({ shells, index }));
    const shellCount = groups.reduce((sum, group) => sum + group.shells, 0);
    const shellFlightMs = Math.max(250, 440 * MIN_AP_SHELL_VELOCITY / (loadedShellVelocity(shipType) ?? MIN_AP_SHELL_VELOCITY));
    const salvo = preparedSalvo || (navalTarget ? resolveSalvo(shipType, navalTarget, shellCount) : {
      shellType: shipType.shellType, targetId: null, impactAngle: null,
      shells: Array.from({ length: shellCount }, () => ({ outcome: "miss", damage: 0 })),
      totalDamage: 0, damageDealt: 0
    });
    shipType.lastSalvo = salvo;
    recordEvent(`${shipType.label} fired ${salvo.shellType} at ${navalTarget?.label || coordinateLabel(target.column, target.row)}.`, [shipType, ...(navalTarget ? [navalTarget] : [])]);
    const launchVisible = unitIsVisible(shipType);
    const tempo = concealmentDemo && battleFlow.phase === "red" ? 0.55 : 1;
    const formationDecks = new Map();
    const formations = groups.map((group) => turretShellFormation(
      group.shells, group.index, shipType.salvoPattern?.length || groups.length, formationDecks));
    const shots = groups.map(async (group, groupIndex) => {
      const groupSize = group.shells;
      const groupStart = groupIndex * (shipType.salvoGroupGapMs ?? 170) * tempo;
      // Turrets fire in sequence; every shell from one turret starts in the same frame.
      await wait(groupStart);
      const flash = createEffect("muzzle-flash", origin);
      flash.hidden = !launchVisible;
      const flashFinished = flash.animate([
        { opacity: 0, transform: "translate(-50%, -50%) scale(.2)" },
        { opacity: 1, transform: "translate(-50%, -50%) scale(1.2)", offset: 0.35 },
        { opacity: 0, transform: "translate(-50%, -50%) scale(1.8)" }
      ], { duration: 150, easing: "ease-out" }).finished.finally(() => flash.remove());
      const shellFlights = [];
      const formation = formations[groupIndex];
      for (let index = 0; index < groupSize; index += 1) {
        const { side, forward } = formation[index];
        const offsetX = sideX * side + forwardX * forward;
        const offsetY = sideY * side + forwardY * forward;
        const shell = createEffect("volley-shell", { x: origin.x + offsetX, y: origin.y + offsetY });
        shell.hidden = !launchVisible;
        shell.style.transform = `translate(-50%, -50%) rotate(${flightAngle}deg)`;
        const animation = shell.animate([
          { left: `${origin.x + offsetX}px`, top: `${origin.y + offsetY}px`, opacity: 1 },
          { left: `${destination.x + offsetX}px`, top: `${destination.y + offsetY}px`, opacity: 1 }
        ], { duration: shellFlightMs * tempo, easing: "cubic-bezier(.35,.05,.75,.95)", fill: "forwards" });
        shellFlights.push(animation.finished.finally(() => shell.remove()));
      }
      await Promise.all([flashFinished, ...shellFlights]);
    });
    await Promise.all(shots);

    const hit = salvo.shells.some((shell) => shell.outcome !== "miss");
    const impactClass = landCells.has(targetKey) || (navalTarget && hit)
      ? (salvo.shellType === "HE" ? "impact-he-explosion" : "impact-explosion") : "impact-splash";
    const impact = createEffect(impactClass, destination);
    impact.hidden = !launchVisible && (!navalTarget || !unitIsVisible(navalTarget));
    const impactAnimation = impact.animate([
      { opacity: 0, transform: "translate(-50%, -50%) scale(.15)" },
      { opacity: 1, transform: "translate(-50%, -50%) scale(1)", offset: 0.35 },
      { opacity: 0, transform: "translate(-50%, -50%) scale(1.65)" }
    ], { duration: 550 * tempo, easing: "ease-out", fill: "forwards" });
    const applyImpact = () => {
      if (!navalTarget || !hit || navalTarget.health <= 0) return;
      salvo.damageDealt = applyDamage(navalTarget, salvo.totalDamage, shipType);
      const newFires = startSalvoFires(shipType, navalTarget, salvo, battleFlow);
      for (const fire of newFires) {
        recordEvent(`Fire started at ${navalTarget.label}'s ${fire.zone}.`, [navalTarget]);
      }
      if (newFires.length) refreshUnitDisplay(navalTarget);
      if (unitIsVisible(navalTarget)) showDamagePopup(destination, salvo.damageDealt);
    };
    const recordResult = () => recordEvent(`${shipType.label} salvo result: ${summarizeSalvo(salvo)}.`, [], [shipType.team]);
    if (!pendingImpacts) applyImpact();
    await impactAnimation.finished;
    impact.remove();
    if (pendingImpacts) {
      pendingImpacts.push(() => {
        applyImpact();
        recordResult();
      });
    } else recordResult();
    return salvo;
  }

  function spendSalvo(ship) {
    ship.gunAttacksRemaining -= 1;
    ship.attacked = ship.gunAttacksRemaining <= 0;
    refreshUnitDisplay(ship);
  }

  function isDestroyerDuel(attacker, target) {
    return attacker.code === "DD" && target?.code === "DD" && attacker.team !== target.team;
  }

  function reactionTurrets(defender, attacker) {
    const key = cellKey(attacker.column, attacker.row);
    if (defender.health <= 0 || defender.team === attacker.team || !ATTACK_CODES.has(defender.code) ||
        defender.gunReloadPending || !visibleToTeam(attacker, defender.team) ||
        hexDistance(defender, attacker) > defender.gunRange || lineOfFireBlocked(defender, key)) return [];
    return turretGroupsForHeading(defender, key, defender.heading).filter(group => group.ready);
  }

  function setFiringSide(ship, target) {
    const angle = bearingBetween(ship, target) - ship.heading;
    ship.angleWhenFiring = ((angle % 360) + 540) % 360 - 180;
    ship.broadsideWhenFiring = ship.angleWhenFiring >= 0 ? "right" : "left";
  }

  function fireReactionSalvo(defender, attacker, groups, pendingImpacts = null) {
    setFiringSide(defender, attacker);
    if (isDestroyerDuel(attacker, defender)) {
      defender.returnFireSalvos += 1;
      recordEvent(`${defender.label} returned fire at ${attacker.label}.`, [defender, attacker]);
    } else {
      recordEvent(`${defender.label} fired a free reaction salvo at ${attacker.label}.`, [defender, attacker]);
    }
    return animateVolley(defender, cellKey(attacker.column, attacker.row), groups, null, pendingImpacts);
  }

  async function exchangeDestroyerSalvo(attacker, defender, targetKey, firingGroups) {
    const groups = reactionTurrets(defender, attacker);
    if (!groups.length) return animateVolley(attacker, targetKey, firingGroups);

    // Commit both shots while both ships are afloat. Neither impact can cancel the other.
    const pendingImpacts = [];
    const [salvo] = await Promise.all([
      animateVolley(attacker, targetKey, firingGroups, null, pendingImpacts),
      fireReactionSalvo(defender, attacker, groups, pendingImpacts)
    ]);
    pendingImpacts.forEach(applyImpact => applyImpact());
    return salvo;
  }

  async function fireSalvoSequence(ship, initialTarget, targetKey, useRemaining, firingGroups, onSalvo) {
    setFiringSide(ship, parseCellKey(targetKey));
    const destroyerDuel = isDestroyerDuel(ship, initialTarget);
    const salvoCount = useRemaining ? ship.gunAttacksRemaining : 1;
    const volleys = [];
    const targetHealthAtStart = initialTarget?.health ?? 0;
    let projectedDamage = 0;
    for (let index = 0; index < salvoCount; index += 1) {
      // Shell results are determined at launch. Stop before another salvo if the ones
      // already launched will sink the target, even while their animations are in flight.
      if (ship.health <= 0 || (initialTarget && (initialTarget.health <= 0 ||
          (useRemaining && !destroyerDuel && projectedDamage >= targetHealthAtStart)))) break;
      const preparedSalvo = useRemaining && !destroyerDuel
        ? resolveSalvo(ship, initialTarget, firingGroups.reduce((sum, group) => sum + group.shells, 0))
        : null;
      if (preparedSalvo) projectedDamage += preparedSalvo.totalDamage;
      spendSalvo(ship);
      onSalvo?.(index + 1, salvoCount);
      if (destroyerDuel) {
        volleys.push(await exchangeDestroyerSalvo(ship, initialTarget, targetKey, firingGroups));
      } else {
        volleys.push(animateVolley(ship, targetKey, firingGroups, preparedSalvo));
        if (useRemaining && index + 1 < salvoCount && projectedDamage < targetHealthAtStart) await wait(180);
      }
    }
    return Promise.all(volleys);
  }

  async function fireVolley(targetKey, useRemaining = false, firingGroups) {
    if (!battleFlow.canControl(selectedUnit) || !gunsReady(selectedUnit) || !firingGroups?.length || targetIsFriendly(targetKey, selectedUnit) || isAnimating) return;
    const initialTarget = unitAt(targetKey, selectedUnit.id);
    if (useRemaining && (!initialTarget || initialTarget.team === selectedUnit.team)) return;
    isAnimating = true;
    firingRemainingSalvos = useRemaining;
    mode = null;
    const shipType = selectedUnit;
    refreshSkillButton();
    clearTacticalHighlights();
    markSelectedOrigin(shipType);
    await wait(TURN_DURATION);
    const completedSalvos = await fireSalvoSequence(shipType, initialTarget, targetKey, useRemaining, firingGroups, (index, total) => {
      updateDetailPanel(shipType, useRemaining ? `Firing salvo ${index} of ${total}` : "Firing volley");
      unitReadout.textContent = `${shipType.code} · Salvo ${index} of ${total}`;
    });
    const totalDamage = completedSalvos.reduce((sum, salvo) => sum + salvo.damageDealt, 0);
    if (shipType.health <= 0 || initialTarget?.health === 0) playEffect(SOUND_PATHS.enemyDestroyed);
    else if (initialTarget && totalDamage > 0) {
      const extensiveApDamage = completedSalvos.some((salvo) => salvo.shellType === "AP") &&
        totalDamage >= Math.max(60, initialTarget.maxHealth * 0.18);
      playEffect(extensiveApDamage ? SOUND_PATHS.hit2 : SOUND_PATHS.hit);
    }
    renderDeveloperLists();
    isAnimating = false;
    firingRemainingSalvos = false;
    if (finishPlayerBattle()) return;
    if (shipType.health <= 0) {
      deselectUnit();
      showSunkDetails(shipType);
      return;
    }
    if (shipType.gunAttacksRemaining > 0) showAttackArea(shipType);
    else if (!shipType.moved) showMovementArea(shipType);
    else markSelectedOrigin(shipType);
    const remainingAfterSink = useRemaining && initialTarget.health <= 0 && shipType.gunAttacksRemaining > 0;
    const status = remainingAfterSink
      ? `Target sunk · ${shipType.gunAttacksRemaining} salvo${shipType.gunAttacksRemaining === 1 ? "" : "s"} ready this turn`
      : useRemaining ? "Salvo sequence complete" : "Volley complete";
    updateDetailPanel(shipType, status);
    unitReadout.textContent = `${shipType.code} · ${status}`;
  }

  function torpedoIsVisible(torpedo, point, viewer = battleFlow.viewTeam) {
    if (developerMode || torpedo.team === viewer) return true;
    const cell = torpedoGeometry.cellAt(point);
    return combatRules.isDetected({ ...cell, team: torpedo.team, health: 1, concealmentRange: torpedo.concealmentRange }, shipTypes);
  }

  function renderTorpedo(torpedo) {
    const marker = document.createElement("span");
    marker.className = `map-torpedo team-${torpedo.team}`;
    marker.dataset.projectileId = String(torpedo.id);
    marker.dataset.ownerId = torpedo.owner.id;
    marker.setAttribute("aria-hidden", "true");
    torpedoElements.set(torpedo.id, marker);
    map.appendChild(marker);
    positionTorpedo(torpedo);
  }

  function positionTorpedo(torpedo) {
    const marker = torpedoElements.get(torpedo.id);
    const point = torpedoGeometry.interpolate(torpedo.origin, torpedo.endpoint, torpedo.progress);
    const display = torpedo.progress === 0 ? torpedo.launchMarker : point;
    marker.style.left = `${display.x}px`;
    marker.style.top = `${display.y}px`;
    marker.dataset.progress = String(torpedo.progress);
    marker.hidden = !torpedoIsVisible(torpedo, point);
  }

  function refreshTorpedoVisibility() {
    torpedoes.forEach(positionTorpedo);
  }

  function removeTorpedo(torpedo) {
    torpedoElements.get(torpedo.id)?.remove();
    torpedoElements.delete(torpedo.id);
    const index = torpedoes.indexOf(torpedo);
    if (index >= 0) torpedoes.splice(index, 1);
  }

  function launchReactions(ship, spread) {
    return shipTypes.filter(defender => torpedoRules.inLaunchSector(cellCenter(defender.column, defender.row), spread))
      .map(defender => ({ defender, groups: reactionTurrets(defender, ship) }))
      .filter(({ groups }) => groups.length);
  }

  async function resolveLaunchReactions(ship, reactions) {
    if (!reactions.length) return;
    const results = await Promise.all(reactions.map(({ defender, groups }) => fireReactionSalvo(defender, ship, groups)));
    if (ship.health <= 0) playEffect(SOUND_PATHS.enemyDestroyed);
    else {
      const damage = results.reduce((sum, salvo) => sum + (salvo.damageDealt || 0), 0);
      if (damage > 0) {
        const extensiveAp = results.some((salvo) => salvo.shellType === "AP") && damage >= Math.max(60, ship.maxHealth * 0.18);
        playEffect(extensiveAp ? SOUND_PATHS.hit2 : SOUND_PATHS.hit);
      }
    }
  }

  async function fireTorpedoes(targetKey) {
    if (!battleFlow.canControl(selectedUnit) || selectedUnit.torpedoed || selectedUnit.torpedoReloadRemaining > 0 ||
        isAnimating || !attackCells.has(targetKey) || !canTargetWithTorpedoes(selectedUnit, targetKey)) return;
    const shipType = selectedUnit;
    const spread = torpedoSpread(shipType, targetKey);
    if (!spread) return;
    isAnimating = true;
    nextTurnButton.disabled = true;
    mode = null;
    refreshSkillButton();
    try {
      await launchSpread(shipType, targetKey, spread);
    } finally {
      isAnimating = false;
      nextTurnButton.disabled = false;
      if (shipType.health <= 0) {
        deselectUnit();
        showSunkDetails(shipType);
      } else {
        updateDetailPanel(shipType, "Torpedoes in the water");
        unitReadout.textContent = `${shipType.code} · Torpedoes advance at the end of the enemy phase`;
        if (!shipType.moved) showMovementArea(shipType);
        else markSelectedOrigin(shipType);
      }
      refreshSkillButton();
    }
    finishPlayerBattle();
  }

  async function launchSpread(shipType, targetKey, spread) {
    const bearing = Math.atan2(spread.middle.y - spread.origin.y, spread.middle.x - spread.origin.x) * 180 / Math.PI;
    const difference = turnAngle(shipType.heading, bearing);
    shipType.angleWhenFiring = difference;
    shipType.broadsideWhenFiring = difference >= 0 ? "right" : "left";
    if (shipType === selectedUnit) {
      clearTacticalHighlights();
      markSelectedOrigin(shipType);
      updateDetailPanel(shipType, "Preparing torpedo launch");
    }
    await wait(TURN_DURATION);
    const reactions = ["DD", "DE"].includes(shipType.code) ? launchReactions(shipType, spread) : [];
    const returnFire = reactions.filter(({ defender }) => isDestroyerDuel(shipType, defender));
    const preLaunchReactions = reactions.filter(({ defender }) => !isDestroyerDuel(shipType, defender));
    if (preLaunchReactions.length && shipType === selectedUnit) updateDetailPanel(shipType, "Receiving reaction fire before launch");
    await resolveLaunchReactions(shipType, preLaunchReactions);
    if (shipType.health <= 0) {
      recordEvent(`${shipType.label} was sunk before its torpedoes could launch.`, [shipType]);
      return;
    }
    shipType.torpedoed = true;
    shipType.torpedoReloadRemaining = shipType.torpedoReloadDuration;
    const forward = { x: Math.cos(bearing * Math.PI / 180), y: Math.sin(bearing * Math.PI / 180) };
    for (const [index, endpoint] of spread.endpoints.entries()) {
      const offset = (index - (spread.endpoints.length - 1) / 2) * TORPEDO_MARKER_SPACING;
      const launchMarker = {
        x: spread.origin.x + forward.x * TORPEDO_MARKER_CLEARANCE - forward.y * offset,
        y: spread.origin.y + forward.y * TORPEDO_MARKER_CLEARANCE + forward.x * offset
      };
      const direction = Math.atan2(endpoint.y - spread.origin.y, endpoint.x - spread.origin.x) * 180 / Math.PI;
      const torpedo = {
        id: ++torpedoSequence, owner: shipType, team: shipType.team, origin: { ...spread.origin }, endpoint, launchMarker,
        bearing: direction, alphaDamage: shipType.torpedoAlphaDamage,
        travelN: shipType.torpedoTravelN, concealmentRange: shipType.torpedoConcealmentRange,
        steps: 0, progress: 0, attemptedTargets: new Set()
      };
      torpedoes.push(torpedo);
      renderTorpedo(torpedo);
    }
    refreshUnitDisplay(shipType);
    const target = parseCellKey(targetKey);
    recordEvent(`${shipType.label} launched ${shipType.torpedoCount} torpedoes toward ${coordinateLabel(target.column, target.row)}.`, [shipType]);
    await resolveLaunchReactions(shipType, returnFire);
  }

  async function advanceIncomingTorpedoes() {
    const team = battleFlow.activeTeam === "friendly" ? "enemy" : "friendly";
    const moving = torpedoes.filter((torpedo) => torpedo.team === team);
    if (!moving.length) return;
    const flights = torpedoGeometry.planTravel(moving, shipTypes, {
      isLand: (cell) => landCells.has(cellKey(cell.column, cell.row)),
      inBounds: (cell) => cell.column >= 0 && cell.column < COLUMNS && cell.row >= 0 && cell.row < ROWS
    });
    if (flights.some(({ torpedo, from }) => torpedoIsVisible(torpedo, from))) {
      unitReadout.textContent = `${team === "friendly" ? "Green" : "Red"} torpedoes advancing`;
    }
    const damagedTargets = new Set();
    const popupCounts = new Map();
    function showTorpedoPopup(target, text) {
      if (!unitIsVisible(target)) return;
      const index = popupCounts.get(target.id) || 0;
      popupCounts.set(target.id, index + 1);
      const center = cellCenter(target.column, target.row);
      showCombatPopup({ x: center.x + [0, -24, 24][index % 3], y: center.y - Math.floor(index / 3) * 18 }, text);
    }
    await Promise.all(flights.map(async (flight) => {
      const { torpedo, from, to, impact } = flight;
      const marker = torpedoElements.get(torpedo.id);
      const missPopups = flight.misses.map(async (miss) => {
        await wait(TORPEDO_STEP_MS * miss.time);
        showTorpedoPopup(miss.target, "Miss");
      });
      marker.hidden = !torpedoIsVisible(torpedo, from);
      const time = TORPEDO_STEP_MS * (impact?.time ?? 1);
      // The initial offset is decorative. Visibility and collisions follow the actual path.
      const displayFrom = torpedo.progress === 0 ? torpedo.launchMarker : from;
      const displayBearing = Math.atan2(to.y - displayFrom.y, to.x - displayFrom.x) * 180 / Math.PI;
      const wake = createEffect("torpedo-foam", displayFrom);
      wake.hidden = marker.hidden;
      wake.style.width = `${Math.hypot(to.x - displayFrom.x, to.y - displayFrom.y)}px`;
      wake.style.transform = `translateY(-50%) rotate(${displayBearing}deg)`;
      const foam = wake.animate([
        { clipPath: "inset(0 100% 0 0)", opacity: 0.9 },
        { clipPath: "inset(0 0 0 0)", opacity: 0.45 }
      ], { duration: Math.max(1, time), fill: "forwards" });
      const movement = marker.animate([
        { left: `${displayFrom.x}px`, top: `${displayFrom.y}px` },
        { left: `${to.x}px`, top: `${to.y}px` }
      ], { duration: Math.max(1, time), easing: "linear", fill: "forwards" });
      // Keep the foam's advancing end synchronized with the triangle's bottom tip.
      foam.startTime = movement.startTime = document.timeline.currentTime;
      let visibilityFrame;
      const startedAt = performance.now();
      if (!developerMode && torpedo.team !== battleFlow.viewTeam) {
        const updateTravelVisibility = () => {
          const fraction = Math.min(1, (performance.now() - startedAt) / Math.max(1, time));
          const point = torpedoGeometry.interpolate(from, to, fraction);
          marker.hidden = !torpedoIsVisible(torpedo, point);
          // Show only the recent foam behind a detected contact, never a trail back to its hidden launch point.
          const display = torpedoGeometry.interpolate(displayFrom, to, fraction);
          wake.hidden = marker.hidden;
          wake.style.left = `${display.x}px`;
          wake.style.top = `${display.y}px`;
          wake.style.width = "28px";
          wake.style.transform = `translateY(-50%) rotate(${displayBearing + 180}deg)`;
          if (fraction < 1) visibilityFrame = requestAnimationFrame(updateTravelVisibility);
        };
        visibilityFrame = requestAnimationFrame(updateTravelVisibility);
      }
      await movement.finished;
      await Promise.all(missPopups);
      if (visibilityFrame) cancelAnimationFrame(visibilityFrame);
      movement.cancel();
      await foam.finished;
      wake.remove();
      torpedo.attemptedTargets = flight.attemptedTargets;
      torpedo.steps += 1;
      torpedo.progress = flight.nextProgress;
      if (flight.stop) {
        removeTorpedo(torpedo);
        let damage = 0;
        if (impact.kind === "hit") {
          damage = applyDamage(impact.target, torpedo.alphaDamage, torpedo.owner);
          if (damage > 0) damagedTargets.add(impact.target);
          if (damage > 0) showTorpedoPopup(impact.target, `−${damage}`);
        }
        const effect = createEffect(damage > 0 ? "impact-explosion" : "impact-splash", to);
        effect.hidden = !torpedoIsVisible(torpedo, to);
        const animation = effect.animate([
          { opacity: 1, transform: "translate(-50%, -50%) scale(.2)" },
          { opacity: 0, transform: "translate(-50%, -50%) scale(1.1)" }
        ], { duration: 240, fill: "forwards" });
        await animation.finished;
        effect.remove();
      } else positionTorpedo(torpedo);
    }));
    if ([...damagedTargets].some((target) => target.health <= 0)) playEffect(SOUND_PATHS.enemyDestroyed);
    else if (damagedTargets.size) playEffect(SOUND_PATHS.hit);
    recordEvent(`${team === "friendly" ? "Green" : "Red"} torpedoes advanced to their next waypoints.`, [], [team]);
    refreshTorpedoVisibility();
  }

  function handleTileClick(key) {
    if (ignoreNextTileClick) {
      ignoreNextTileClick = false;
      return;
    }
    if (arrivalHeading) {
      const heading = arrivalHeading.options.get(key);
      if (heading !== undefined) arrivalHeading.resolve(heading);
      return;
    }
    if (isAnimating) return;
    if (terrainMode) return;
    if (setupMode) {
      if (placementOrder) placeUnit(key);
      return;
    }
    const visibleEnemy = shipTypes.find((ship) => !battleFlow.canControl(ship) && ship.health > 0 &&
      cellKey(ship.column, ship.row) === key && unitIsVisible(ship));
    if (placementOrder) {
      placeUnit(key);
    } else if ((mode === "attack" || mode === "salvo-skill" || mode === "torpedo") && selectedUnit && targetIsFriendly(key, selectedUnit)) {
      return;
    } else if (attackCells.has(key) && (gunRangeOpen() || mode === "torpedo")) {
      issueRangedOrder(key);
    } else if (mode === "move" && reachableState?.has(key)) {
      moveSelectedUnit(key);
    } else if (visibleEnemy) {
      if (inspectedEnemy?.id === visibleEnemy.id) deselectUnit();
      else inspectEnemy(unitElements.get(visibleEnemy.id), visibleEnemy);
    } else if (selectedUnit && (mode === "move" || mode === "attack" || mode === "salvo-skill" || mode === "torpedo")) {
      deselectUnit();
    } else if (inspectedEnemy) {
      deselectUnit();
    }
  }

  function refreshPhaseUI() {
    document.body.dataset.phase = battleFlow.phase;
    turnNumber.textContent = String(battleFlow.turn);
    phaseName.textContent = `${battleFlow.phase === "green" ? "Green" : "Red"} phase`;
    phaseButtonLabel.textContent = battleFlow.buttonLabel;
    nextTurnButton.title = `${battleFlow.buttonLabel} (Q)`;
    shipTypes.forEach(refreshUnitDisplay);
    updateDetection();
    refreshLogVisibility();
  }

  function resolvePhaseEffects() {
    let healedShip = false;
    for (const ship of shipTypes) {
      if (ship.team !== battleFlow.activeTeam) continue;
      if (ship.fires.length) {
        tickFires(ship, battleFlow, applyDamage);
        refreshUnitDisplay(ship);
      }
      const healing = skillRules.resolveRepairParty(ship, battleFlow);
      if (healing > 0) {
        healedShip = true;
        refreshUnitDisplay(ship);
        recordEvent(`${ship.label} restored ${healing} HP with Repair Party (${ship.health}/${ship.maxHealth} HP).`, [], [ship.team]);
      }
    }
    if (healedShip) renderDeveloperLists();
  }

  function hasRemainingActions(ship) {
    if (!battleFlow.canControl(ship)) return false;
    if (ship.skills.some((id) => skillRules.canActivate(ship, id, battleFlow.phaseIndex))) return true;
    if (!ship.moved) return true;
    if (gunsReady(ship)) {
      for (const key of calculateRadius(ship, ship.gunRange)) {
        if (canTargetWithGuns(ship, key)) return true;
      }
    }
    if (torpedoesReady(ship)) {
      for (const key of calculateRadius(ship, ship.torpedoRange)) {
        if (canTargetWithTorpedoes(ship, key)) return true;
      }
    }
    return false;
  }

  function redObservation() {
    return window.NAVAL_AI.observe("enemy", shipTypes, torpedoes, {
      visible: visibleToTeam,
      torpedoRange: ship => TORPEDO_CODES.has(ship.code) ? ship.torpedoRange : 0,
      readiness(ship) {
        const available = id => skillRules.canActivate(ship, id, battleFlow.phaseIndex);
        const heal = skillRules.repairPartyConfig(ship);
        return {
          spotted: shipIsDetected(ship), armed: ATTACK_CODES.has(ship.code),
          ready: gunsReady(ship), tubes: torpedoesReady(ship),
          reloading: ship.gunReloadPending, extinguish: available(skillRules.DAMAGE_CONTROL),
          repair: available(skillRules.REPAIR_PARTY), healAmount: (heal?.healingFraction || 0) * ship.maxHealth,
          radar: available("surveillance-radar"), radarRange: skillRules.definitions["surveillance-radar"].range,
          boost: available("main-battery-reload-booster"),
          salvoPattern: ship.salvoPattern?.slice(), turretPositions: ship.turretPositions?.slice(),
          forwardFiringAngle: ship.forwardFiringAngle, backwardFiringAngle: ship.backwardFiringAngle
        };
      },
      detectedTorpedo(projectile, team) {
        const point = torpedoGeometry.interpolate(projectile.origin, projectile.endpoint, projectile.progress);
        return torpedoIsVisible(projectile, point, team) ? torpedoGeometry.cellAt(point) : null;
      }
    });
  }

  function bearingBetween(from, to) {
    const a = torpedoGeometry.center(from), b = torpedoGeometry.center(to);
    return Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  }

  function estimateGunDamage(ship, cell, target, shellType) {
    const attacker = { ...ship, shellType };
    const range = hexDistance(cell, target);
    const groups = turretGroupsForHeading({ ...ship, column: cell.column, row: cell.row },
      cellKey(target.column, target.row), cell.heading ?? ship.heading);
    const shells = groups.reduce((sum, group) => sum + (group.ready ? group.shells : 0), 0);
    if (!shells) return 0;
    const damage = combatRules.expectedShellDamage(attacker, target, range, bearingBetween(target, cell));
    if (shellType === "AP") return damage * shells;
    const chance = window.NAVAL_COMBAT_RULES.heFireChance(ship.mainGunCaliberMm);
    const hit = 1 - combatRules.calculateMissChance(attacker, target, range);
    // Assign only partial value to future fire damage since the target can clear it.
    const freeZones = FIRE_ZONES.length - target.fires;
    const ignitions = freeZones * (1 - (1 - chance * hit / FIRE_ZONES.length) ** shells);
    return damage * shells + ignitions * target.maxHealth * 0.045;
  }

  function arrivalHeadingOptions(ship, course) {
    const { cell, heading } = course;
    const options = new Map([[cellKey(cell.column, cell.row), heading]]);
    if (course.blockedRudder) return options;
    for (const key of calculateRadius(cell, ARRIVAL_HEADING_RADIUS)) {
      const bearing = courseBearing(cell, parseCellKey(key));
      if (Math.abs(turnAngle(heading, bearing)) <= ship.arrivalTurnLimit + 1e-6) options.set(key, bearing);
    }
    return options;
  }

  function availableManeuvers(ship, known) {
    const courses = calculateReachable(ship, known);
    const options = courses.size ? [...courses.values()] : [stationaryCourse(ship)];
    return options.flatMap(course => [...new Set(arrivalHeadingOptions(ship, course).values())]
      .map(heading => ({ column: course.cell.column, row: course.cell.row, heading })));
  }

  function chooseSpread(ship, view) {
    let best = null;
    const options = {
      inBounds: insideMap,
      isLand: cell => landCells.has(cellKey(cell.column, cell.row)),
      // Trace possible encounters without sampling combat RNG or hidden units.
      random: () => 1
    };
    for (const key of calculateRadius(ship, ship.torpedoRange)) {
      const cell = parseCellKey(key);
      if (hexDistance(ship, cell) !== ship.torpedoRange || !torpedoBearingAllowed(ship.code, ship.heading, bearingBetween(ship, cell)) ||
          view.fleet.some(ally => !hexDistance(ally, cell))) continue;
      const spread = torpedoSpread(ship, key);
      if (!spread) continue;
      let score = 0;
      for (const endpoint of spread.endpoints) {
        const bearing = Math.atan2(endpoint.y - spread.origin.y, endpoint.x - spread.origin.x) * 180 / Math.PI;
        const trial = { team: ship.team, origin: spread.origin, endpoint, bearing,
          travelN: 1, progress: 0, steps: 0 };
        const [flight] = torpedoGeometry.planTravel([trial], view.contacts, options);
        for (const encounter of flight.misses) {
          const target = encounter.target;
          const firstStep = hexDistance(ship, target) <= ship.torpedoRange / ship.torpedoTravelN;
          score += torpedoRules.hitChance(target.heading, bearing) * (firstStep ? 1 : 0.35);
        }
      }
      if (ship.spotted) {
        for (const enemy of view.contacts) {
          if (hexDistance(ship, enemy) <= enemy.gunRange && torpedoRules.inLaunchSector(torpedoGeometry.center(enemy), spread) &&
              !lineOfFireBlocked(enemy, cellKey(ship.column, ship.row))) score -= 0.25 * ship.maxHealth / ship.health;
        }
      }
      if (score > 0.1 && (!best || score > best.score)) best = { cell, score };
    }
    return best?.cell;
  }

  function createRedCommander() {
    return window.NAVAL_AI.createCommander({
      width: COLUMNS, height: ROWS, distance: hexDistance, center: torpedoGeometry.center,
      neighbors: cell => getNeighbors(cell.column, cell.row),
      water: cell => !landCells.has(cellKey(cell.column, cell.row)),
      clear: (cell, target) => !lineOfFireBlocked(cell, cellKey(target.column, target.row)),
      reachable: availableManeuvers, estimate: estimateGunDamage, spreads: chooseSpread
    }, playerObjective);
  }

  async function executeRedOrder(order) {
    const ship = shipTypes.find(unit => unit.team === "enemy" && unit.id === order.id);
    if (!ship || ship.health <= 0 || ship.team !== battleFlow.activeTeam) return false;
    if (order.skill) {
      if (!skillRules.activate(ship, order.skill, battleFlow.phaseIndex)) return false;
      refreshUnitDisplay(ship);
      updateDetection();
      recordEvent(`${ship.label} activated ${skillRules.definitions[order.skill].name}.`, [], [ship.team]);
    } else if (order.move) {
      const key = cellKey(order.move.column, order.move.row);
      const view = redObservation();
      const courses = calculateReachable(ship, [...view.fleet, ...view.contacts]);
      const staying = key === cellKey(ship.column, ship.row);
      const planned = staying && !courses.size ? stationaryCourse(ship) : courses.get(key);
      if (ship.moved || !planned || !Number.isFinite(order.move.heading)) return false;
      const requested = order.move.heading;
      const plannedHeadings = [...arrivalHeadingOptions(ship, planned).values()];
      if (!plannedHeadings.some(angle => Math.abs(turnAngle(angle, requested)) < 1e-6)) return false;
      const course = unobstructedCourse(ship, planned);
      if (course.path.length) await moveShip(ship, course, false);
      const legalHeadings = [...arrivalHeadingOptions(ship, course).values()];
      const heading = legalHeadings.reduce((best, angle) =>
        Math.abs(turnAngle(angle, requested)) < Math.abs(turnAngle(best, requested)) ? angle : best);
      completeMovement(ship, heading);
    } else if (order.fire) {
      const key = cellKey(order.fire.column, order.fire.row);
      const target = unitAt(key, ship.id, ship.team);
      if (!gunsReady(ship) || !target || hexDistance(ship, target) > ship.gunRange || !canTargetWithGuns(ship, key)) return false;
      const groups = turretGroupsForHeading(ship, key, ship.heading).filter((group) => group.ready);
      const salvos = await fireSalvoSequence(ship, target, key, true, groups);
      if (ship.health <= 0 || target.health <= 0) playEffect(SOUND_PATHS.enemyDestroyed);
      else if (salvos.some(salvo => salvo.damageDealt)) playEffect(SOUND_PATHS.hit);
    } else if (order.launch) {
      const key = cellKey(order.launch.column, order.launch.row);
      if (!torpedoesReady(ship) || !canTargetWithTorpedoes(ship, key)) return false;
      await launchSpread(ship, key, torpedoSpread(ship, key));
    } else if (order.ammo && ATTACK_CODES.has(ship.code) && !ship.gunReloadPending) {
      switchAmmo(ship, order.ammo);
      refreshUnitDisplay(ship);
    } else return false;
    return true;
  }

  async function playRedPhase() {
    refreshPhaseUI();
    await wait(350);
    while (!resolvedBattleWinner()) {
      const order = redCommander.choose(redObservation(), battleFlow.turn);
      if (!order) break;
      if (!await executeRedOrder(order)) {
        console.error("Invalid AI order", order);
        break;
      }
    }
  }

  function resolvedBattleWinner() {
    const winner = playerObjective?.result(shipTypes);
    if (!winner || winner === "draw") return winner;
    // Delayed torpedoes can still hit after their launching fleet has sunk.
    return torpedoes.some(torpedo => torpedo.team !== winner) ? null : winner;
  }

  function finishPlayerBattle() {
    battleResult = resolvedBattleWinner();
    if (!battleResult) return false;
    const result = battleResult === "draw" ? "Draw" : battleResult === "friendly" ? "Victory" : "Defeat";
    phaseName.textContent = result;
    nextTurnButton.disabled = true;
    phaseButtonLabel.textContent = "Battle over";
    recordEvent(result);
    const end = document.createElement("dialog");
    end.className = "combat-confirmation";
    end.innerHTML = `<h2>${result}</h2><p>${battleResult === "draw" ? "Both fleets were lost." :
      battleResult === "friendly" ? "You destroyed the Red fleet." : "The Green fleet was destroyed."}</p>
      <div class="combat-confirmation-actions"><button type="button">Play again</button><button type="button">Campaign</button></div>`;
    end.querySelector("button").onclick = () => location.reload();
    end.querySelector("button:last-child").onclick = () => location.assign(exitCombatLink.href);
    end.oncancel = event => event.preventDefault();
    document.body.appendChild(end);
    end.showModal();
    return true;
  }

  function requestPhaseAdvance() {
    if (battleResult || isAnimating || setupMode || terrainMode || confirmationDialog.open) return;
    if (shipTypes.some(hasRemainingActions)) {
      showCombatConfirmation(battleFlow.buttonLabel, "Your fleet still has actions available.", advancePhase);
    } else {
      advancePhase();
    }
  }

  async function advancePhase() {
    if (isAnimating || setupMode || terrainMode) return;
    map.querySelectorAll(".radar-sweep").forEach((sweep) => sweep.remove());
    deselectUnit();
    setLogOpen(false);
    isAnimating = true;
    nextTurnButton.disabled = true;
    try {
      await advanceIncomingTorpedoes();
      resolvePhaseEffects();
      if (finishPlayerBattle()) return;
      let turnEnded = beginNextPhase();
      recordEvent(`${battleFlow.phase === "green" ? "Green" : "Red"} phase began.`);
      if (concealmentDemo && battleFlow.phase === "red") {
        await playRedPhase();
        if (finishPlayerBattle()) return;
        await advanceIncomingTorpedoes();
        resolvePhaseEffects();
        if (finishPlayerBattle()) return;
        recordEvent("Red phase ended.");
        turnEnded = beginNextPhase();
      }
      refreshPhaseUI();
      unitReadout.textContent = `Turn ${battleFlow.turn} · ${phaseName.textContent}`;
      if (turnEnded) recordEvent(`Turn ${battleFlow.turn} began · Green phase.`);
    } finally {
      isAnimating = false;
      nextTurnButton.disabled = Boolean(battleResult);
      refreshSkillButton();
    }
  }

  function beginNextPhase() {
    const turnEnded = battleFlow.advance();
    if (turnEnded) restoreTurnActions();
    for (const ship of shipTypes) {
      if (ship.team !== battleFlow.activeTeam || ship.health <= 0 || !ship.returnFireSalvos) continue;
      const spent = ship.returnFireSalvos;
      skillRules.syncSalvoAllowance(ship);
      ship.gunAttacksSpentThisTurn += spent;
      ship.returnFireSalvos = 0;
      skillRules.syncSalvoAllowance(ship);
      recordEvent(`${ship.label} spent ${spent} salvo${spent === 1 ? "" : "s"} on return fire.`, [], [ship.team]);
    }
    return turnEnded;
  }

  function restoreTurnActions() {
    shipTypes.forEach((ship) => {
      const expired = ship.skills.filter((id) => skillRules.turnsRemaining(ship, id) === 1);
      const ready = ship.skills.filter((id) => skillRules.cooldownRemaining(ship, id) === 1 && skillRules.usesRemaining(ship, id) > 0);
      skillRules.endTurn(ship);
      expired.forEach((id) => recordEvent(`${ship.label}'s ${skillRules.definitions[id].name} expired; four-turn cooldown began.`, [], [ship.team]));
      ready.forEach((id) => recordEvent(`${ship.label}'s ${skillRules.definitions[id].name} is ready.`, [], [ship.team]));
      if (ship.health > 0) {
        ship.moved = false;
        ship.attacked = false;
        ship.gunReloadPending = false;
        ship.airUsed = false;
        if (ship.torpedoReloadRemaining > 0) {
          ship.torpedoReloadRemaining -= 1;
          if (ship.torpedoReloadRemaining === 0) {
            ship.torpedoed = false;
            recordEvent(`${ship.label}'s torpedoes finished reloading.`, [], [ship.team]);
          }
        } else if (!ship.torpedoReloadDuration) {
          ship.torpedoed = false;
        }
      } else if (ship.wreckTurnsRemaining > 0) {
        ship.wreckTurnsRemaining -= 1;
        if (ship.wreckTurnsRemaining === 0) recordEvent(`${ship.label}'s wreck cleared; death marker remains.`, [ship]);
      }
      refreshUnitDisplay(ship);
    });
    renderDeveloperLists();
  }

  function clampScale(nextScale, width, height) {
    const fitScale = Math.min(width / MAP_WIDTH, height / MAP_HEIGHT) * 0.96;
    return Math.min(MAX_SCALE, Math.max(fitScale * MIN_FIT_RATIO, Math.round(nextScale * 10000) / 10000));
  }

  function setScale(nextScale, { preserveAnchor = true, cursor, mapPoint } = {}) {
    if (dragState) stopDragging();
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    const bounds = cursor ? viewport.getBoundingClientRect() : null;
    const anchorX = cursor ? cursor.clientX - bounds.left - viewport.clientLeft : width / 2;
    const anchorY = cursor ? cursor.clientY - bounds.top - viewport.clientTop : height / 2;
    const mapX = mapPoint?.x ?? (viewport.scrollLeft + anchorX - (parseFloat(map.style.left) || 0)) / scale;
    const mapY = mapPoint?.y ?? (viewport.scrollTop + anchorY - (parseFloat(map.style.top) || 0)) / scale;
    scale = clampScale(nextScale, width, height);
    const scaledWidth = MAP_WIDTH * scale;
    const scaledHeight = MAP_HEIGHT * scale;
    // Give both axes some room to pan, even when the entire map fits on screen.
    const margin = Math.min(MAX_PAN_MARGIN, Math.round(Math.min(width, height) * PAN_MARGIN_RATIO));
    const stageWidth = Math.max(width, scaledWidth) + 2 * margin;
    const stageHeight = Math.max(height, scaledHeight) + 2 * margin;
    const mapLeft = (stageWidth - scaledWidth) / 2;
    const mapTop = (stageHeight - scaledHeight) / 2;
    stage.style.width = `${stageWidth}px`;
    stage.style.height = `${stageHeight}px`;
    map.style.left = `${mapLeft}px`;
    map.style.top = `${mapTop}px`;
    map.style.transform = `scale(${scale})`;
    if (preserveAnchor) {
      // Finish zooming before the next pointerdown captures the pan origin.
      viewport.scrollTo(mapLeft + mapX * scale - anchorX, mapTop + mapY * scale - anchorY);
    } else {
      viewport.scrollTo((stageWidth - width) / 2, (stageHeight - height) / 2);
    }
  }

  function resetView() {
    const fit = Math.min(viewport.clientWidth / MAP_WIDTH, viewport.clientHeight / MAP_HEIGHT) * 0.96;
    setScale(fit, { preserveAnchor: false });
  }

  function panPosition(drag, x, y) {
    return {
      left: Math.max(0, Math.min(drag.maxLeft, drag.scrollLeft + drag.x - x)),
      top: Math.max(0, Math.min(drag.maxTop, drag.scrollTop + drag.y - y))
    };
  }

  function stopDragging(event) {
    const drag = dragState;
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    dragState = null;
    if (drag.moved) {
      if (event?.type === "pointerup") {
        const { left, top } = panPosition(drag, event.clientX, event.clientY);
        viewport.scrollTo(left, top);
      }
      ignoreNextTileClick = true;
      window.setTimeout(() => { ignoreNextTileClick = false; }, 0);
    }
    viewport.classList.remove("is-dragging");
    if (viewport.hasPointerCapture(drag.pointerId)) viewport.releasePointerCapture(drag.pointerId);
  }

  function bindTouchControls() {
    const fingers = new Map();
    const tapSlop = 8;
    const holdDelay = 450;
    let gesture = null;
    let holdTimer = 0;
    let pinchFrame = 0;
    let touchInput = false;
    let firstTouch = true;

    function measurePinch() {
      const [a, b] = fingers.values();
      return {
        clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2,
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
      };
    }

    function updatePinch(commit = false) {
      pinchFrame = 0;
      const cursor = measurePinch();
      const next = clampScale(scale * cursor.distance / gesture.distance, gesture.width, gesture.height);
      const { mapPoint, rect } = gesture;
      if (commit) {
        stage.style.transform = "";
        stage.style.willChange = "";
        setScale(next, { cursor, mapPoint });
        return;
      }
      // Preview on one layer. Resize the scroll area and rasterize at the
      // final resolution only when the pinch ends.
      const ratio = next / scale;
      const x = cursor.clientX - rect.left - gesture.x * ratio;
      const y = cursor.clientY - rect.top - gesture.y * ratio;
      stage.style.transform = `translate(${x}px, ${y}px) scale(${ratio})`;
    }

    function finishPinch() {
      if (gesture?.kind !== "pinch") return;
      cancelAnimationFrame(pinchFrame);
      updatePinch(true);
    }

    function startGesture(allowTap) {
      clearTimeout(holdTimer);
      if (gesture?.kind === "preview") restoreCommittedFacing();
      if (fingers.size >= 2) {
        const { clientX, clientY, distance } = measurePinch();
        const mapRect = map.getBoundingClientRect();
        const rect = stage.getBoundingClientRect();
        // Lock the original map point to the moving midpoint, even as the fingers drift.
        stage.style.willChange = "transform";
        gesture = { kind: "pinch", rect, distance, width: viewport.clientWidth, height: viewport.clientHeight,
          x: clientX - rect.left, y: clientY - rect.top,
          mapPoint: { x: (clientX - mapRect.left) / scale, y: (clientY - mapRect.top) / scale } };
      } else if (fingers.size === 1) {
        const [finger] = fingers.values();
        gesture = { kind: allowTap ? "tap" : "pan", ...finger, left: viewport.scrollLeft, top: viewport.scrollTop };
        if (allowTap && finger.target) holdTimer = setTimeout(holdTarget, holdDelay);
      } else {
        gesture = null;
      }
    }

    function holdTarget() {
      const target = gesture.target;
      gesture.kind = "hold";
      if (!map.contains(target)) return;
      const key = target.dataset.cell;
      if (!terrainMode && key && (arrivalHeading || gunRangeOpen() || mode === "torpedo")) {
        gesture.kind = "preview";
        previewMovementFacing(key);
      } else if (!terrainMode && key && (mode !== "move" || !reachableState?.has(key))) {
        // Resting on empty water must not lock out a subsequent drag.
        gesture.kind = "pan";
      } else {
        // Reuse the same permission checks and orders as a mouse right-click.
        target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
        if (terrainMode) gesture.kind = "paint";
      }
    }

    // Route taps explicitly. Don't let a browser-generated click or long-press
    // menu issue a second order after a pinch, drag, or hold.
    function suppressCompatibilityEvent(event) {
      if (!event.isTrusted || (!touchInput && event.pointerType !== "touch")) return;
      if (event.type === "click" && event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    }
    // A hold may open a panel directly under the finger before release.
    viewport.addEventListener("touchstart", (event) => event.preventDefault(), { passive: false });
    viewport.addEventListener("click", suppressCompatibilityEvent, true);
    viewport.addEventListener("contextmenu", suppressCompatibilityEvent, true);

    viewport.addEventListener("pointerdown", (event) => {
      touchInput = event.pointerType === "touch";
      if (!touchInput) return;
      event.preventDefault();
      if (firstTouch && viewport.clientWidth <= 760 && detailPanel.hidden && !detailPanel.classList.contains("is-collapsed")) {
        detailCollapse.click();
      }
      firstTouch = false;
      viewport.setPointerCapture(event.pointerId);
      finishPinch();
      fingers.set(event.pointerId, {
        x: event.clientX, y: event.clientY, target: event.target.closest(".hex-cell, .map-unit")
      });
      startGesture(fingers.size === 1 && event.isPrimary);
    });
    viewport.addEventListener("pointermove", (event) => {
      const finger = fingers.get(event.pointerId);
      if (!finger) return;
      finger.x = event.clientX;
      finger.y = event.clientY;
      if (gesture.kind === "pinch") {
        if (!pinchFrame) pinchFrame = requestAnimationFrame(() => updatePinch());
        return;
      }
      const dx = finger.x - gesture.x;
      const dy = finger.y - gesture.y;
      if (gesture.kind === "tap" && Math.hypot(dx, dy) >= tapSlop) {
        clearTimeout(holdTimer);
        gesture.kind = "pan";
      }
      if (gesture.kind === "pan") {
        viewport.scrollTo(gesture.left - dx, gesture.top - dy);
      } else if (gesture.kind === "paint" || gesture.kind === "preview") {
        const tile = document.elementFromPoint(finger.x, finger.y)?.closest(".hex-cell");
        if (tile === gesture.target) return;
        gesture.target = tile;
        if (gesture.kind === "preview") restoreCommittedFacing();
        if (!tile) return;
        if (gesture.kind === "paint") paintTerrain(tile.dataset.cell);
        else previewMovementFacing(tile.dataset.cell);
      }
    });
    function finishTouch(event) {
      if (!fingers.has(event.pointerId)) return;
      const released = event.type === "pointerup";
      finishPinch();
      const tap = released && gesture.kind === "tap" &&
        Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < tapSlop;
      const target = gesture.target;
      fingers.delete(event.pointerId);
      startGesture(false);
      if (tap && target && map.contains(target)) target.click();
    }
    viewport.addEventListener("pointerup", finishTouch);
    viewport.addEventListener("pointercancel", finishTouch);
    viewport.addEventListener("lostpointercapture", finishTouch);
  }

  function clampDetailPanel() {
    if (!detailPanel.style.left) return;
    const maxLeft = Math.max(8, tacticalBoard.clientWidth - detailPanel.offsetWidth - 8);
    const maxTop = Math.max(8, tacticalBoard.clientHeight - detailPanel.offsetHeight - 8);
    detailPanel.style.left = `${Math.max(8, Math.min(parseFloat(detailPanel.style.left), maxLeft))}px`;
    detailPanel.style.top = `${Math.max(8, Math.min(parseFloat(detailPanel.style.top), maxTop))}px`;
  }

  function clampDeveloperPanel() {
    if (!developerPanel.style.left) return;
    const maxLeft = Math.max(8, tacticalBoard.clientWidth - developerPanel.offsetWidth - 8);
    const maxTop = Math.max(8, tacticalBoard.clientHeight - 98);
    const left = Math.max(8, Math.min(parseFloat(developerPanel.style.left), maxLeft));
    const top = Math.max(8, Math.min(parseFloat(developerPanel.style.top), maxTop));
    developerPanel.style.left = `${left}px`;
    developerPanel.style.top = `${top}px`;
    developerPanel.style.setProperty("--panel-top", `${top}px`);
  }

  detailCollapse.addEventListener("click", () => {
    const collapsed = detailPanel.classList.toggle("is-collapsed");
    detailCollapse.setAttribute("aria-expanded", String(!collapsed));
    detailCollapse.setAttribute("aria-label", collapsed ? "Expand ship details" : "Collapse ship details");
    detailCollapse.textContent = collapsed ? "+" : "−";
    clampDetailPanel();
  });
  detailHeading.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest("button")) return;
    const boardRect = tacticalBoard.getBoundingClientRect();
    const panelRect = detailPanel.getBoundingClientRect();
    detailPanel.style.left = `${panelRect.left - boardRect.left}px`;
    detailPanel.style.top = `${panelRect.top - boardRect.top}px`;
    detailPanel.style.right = "auto";
    detailPanel.style.bottom = "auto";
    detailDragState = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      left: parseFloat(detailPanel.style.left), top: parseFloat(detailPanel.style.top) };
    detailHeading.setPointerCapture(event.pointerId);
    detailHeading.classList.add("is-dragging");
    event.preventDefault();
  });
  detailHeading.addEventListener("pointermove", (event) => {
    if (!detailDragState || event.pointerId !== detailDragState.pointerId) return;
    detailPanel.style.left = `${detailDragState.left + event.clientX - detailDragState.x}px`;
    detailPanel.style.top = `${detailDragState.top + event.clientY - detailDragState.y}px`;
    clampDetailPanel();
  });
  function stopDetailDragging(event) {
    if (!detailDragState || event.pointerId !== detailDragState.pointerId) return;
    if (detailHeading.hasPointerCapture(event.pointerId)) detailHeading.releasePointerCapture(event.pointerId);
    detailDragState = null;
    detailHeading.classList.remove("is-dragging");
  }
  detailHeading.addEventListener("pointerup", stopDetailDragging);
  detailHeading.addEventListener("pointercancel", stopDetailDragging);

  detailClose.addEventListener("click", deselectUnit);
  function compassHeading(heading) {
    const degrees = ((Math.round(heading + 90) % 360) + 360) % 360;
    return `${String(degrees).padStart(3, "0")}°`;
  }

  async function confirmArrivalHeading(ship, course) {
    clearTacticalHighlights();
    const origin = cellKey(ship.column, ship.row);
    const options = arrivalHeadingOptions(ship, course);

    const labels = new Map();
    for (const [key, heading] of options) {
      const tile = tileElements.get(key);
      labels.set(tile, { label: tile.getAttribute("aria-label"), disabled: tile.hasAttribute("aria-disabled") });
      tile.removeAttribute("aria-disabled");
      const cell = parseCellKey(key);
      tile.setAttribute("aria-label", key === origin ? `Keep heading ${compassHeading(heading)}` :
        `Face ${coordinateLabel(cell.column, cell.row)}, heading ${compassHeading(heading)}`);
      highlightTile(key, "is-facing-option", { focusable: true });
    }

    detailPanel.hidden = true;
    refreshSkillButton();
    tacticalBoard.classList.add("is-choosing-heading");
    unitReadout.textContent = options.size > 1
      ? "Choose a highlighted hex to face it, or select your ship to keep course."
      : "Select your ship to keep the arrival heading.";
    const marker = unitElements.get(ship.id);
    const heading = await new Promise(resolve => {
      arrivalHeading = { ship, options, resolve };
      tileElements.get(origin).focus({ preventScroll: true });
    });

    arrivalHeading = null;
    tacticalBoard.classList.remove("is-choosing-heading");
    clearTacticalHighlights();
    for (const [tile, { label, disabled }] of labels) {
      tile.setAttribute("aria-label", label);
      if (disabled) tile.setAttribute("aria-disabled", "true");
    }
    marker.focus({ preventScroll: true });
    setShipHeading(ship, heading, false);
    await waitForHullTurn(marker);
    completeMovement(ship, heading);
  }

  map.addEventListener("focusin", event => {
    if (arrivalHeading && event.target.dataset.cell) previewMovementFacing(event.target.dataset.cell);
  });
  map.addEventListener("focusout", event => {
    if (arrivalHeading && event.target.classList.contains("is-facing-option")) restoreCommittedFacing();
  });

  const confirmationDialog = document.createElement("dialog");
  confirmationDialog.className = "combat-confirmation";
  confirmationDialog.setAttribute("aria-labelledby", "combat-confirmation-title");
  confirmationDialog.setAttribute("aria-describedby", "combat-confirmation-message");
  confirmationDialog.innerHTML = `
    <form method="dialog">
      <h2 id="combat-confirmation-title"></h2>
      <p id="combat-confirmation-message"></p>
      <div class="combat-confirmation-actions">
        <button type="submit" value="cancel" autofocus>Cancel</button>
        <button type="submit" value="confirm"></button>
      </div>
    </form>`;
  document.body.appendChild(confirmationDialog);

  function showCombatConfirmation(action, message, onConfirm) {
    if (confirmationDialog.open) return;
    confirmationDialog.querySelector("h2").textContent = `${action}?`;
    confirmationDialog.querySelector("p").textContent = message;
    confirmationDialog.querySelector('[value="confirm"]').textContent = action;
    confirmationDialog.returnValue = "";
    confirmationDialog.addEventListener("close", () => {
      if (confirmationDialog.returnValue === "confirm") onConfirm();
    }, { once: true });
    confirmationDialog.showModal();
  }

  exitCombatLink.addEventListener("click", (event) => {
    event.preventDefault();
    showCombatConfirmation("Exit Combat", "Leave the current battle?", () => window.location.assign(exitCombatLink.href));
  });
  nextTurnButton.addEventListener("click", requestPhaseAdvance);
  logToggle.addEventListener("click", () => setLogOpen(!logPanel.classList.contains("is-open")));
  logClose.addEventListener("click", () => setLogOpen(false));
  gunOrderButton.addEventListener("click", activateGunMode);
  torpedoOrderButton.addEventListener("click", activateTorpedoMode);
  document.querySelector(".combat-skills").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button && !button.disabled) playEffect(SOUND_PATHS.controlClick, 0.26);
  }, true);
  window.addEventListener("blur", clearAmmoConfirmation);
  window.addEventListener("pointerdown", clearAmmoConfirmation, true);
  fireRemainingButton.addEventListener("click", activateFireRemainingSkill);
  apButton.addEventListener("click", () => loadAmmunition("AP"));
  heButton.addEventListener("click", () => loadAmmunition("HE"));
  consumableButtons.forEach((button) => button.addEventListener("click", () => activateConsumable(button.dataset.consumable)));
  window.addEventListener("keydown", (event) => {
    if (battleResult || event.repeat || confirmationDialog.open || arrivalHeading) return;
    const key = event.key.toLowerCase();
    const shortcutAllowed = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
      !event.target.closest("input, select, textarea, [contenteditable]");
    if (shortcutAllowed && (key === "1" || key === "2")) {
      event.preventDefault();
      confirmAmmoShortcut(key === "1" ? apButton : heButton, key);
      return;
    }
    clearAmmoConfirmation();
    if (!shortcutAllowed || !["e", "q", "y", "o", "r", "t"].includes(key)) return;
    event.preventDefault();
    if (key === "q") requestPhaseAdvance();
    else if (key === "y") activateConsumable("surveillance-radar");
    else if (key === "o") activateConsumable("main-battery-reload-booster");
    else if (key === "r") activateConsumable(skillRules.DAMAGE_CONTROL);
    else if (key === "t") activateConsumable(skillRules.REPAIR_PARTY);
    else activateFireRemainingSkill();
  });
  developerPanelToggle.addEventListener("click", () => {
    const collapsed = developerPanel.classList.toggle("is-collapsed");
    developerPanelToggle.setAttribute("aria-expanded", String(!collapsed));
    developerPanelToggle.setAttribute("aria-label", collapsed ? "Expand developer panel" : "Collapse developer panel");
    clampDeveloperPanel();
  });
  developerDragHandle?.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const boardRect = tacticalBoard.getBoundingClientRect();
    const panelRect = developerPanel.getBoundingClientRect();
    developerPanel.style.left = `${panelRect.left - boardRect.left}px`;
    developerPanel.style.top = `${panelRect.top - boardRect.top}px`;
    developerDragState = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      left: parseFloat(developerPanel.style.left), top: parseFloat(developerPanel.style.top) };
    developerDragHandle.setPointerCapture(event.pointerId);
    developerDragHandle.classList.add("is-dragging");
    event.preventDefault();
  });
  developerDragHandle?.addEventListener("pointermove", (event) => {
    if (!developerDragState || event.pointerId !== developerDragState.pointerId) return;
    developerPanel.style.left = `${developerDragState.left + event.clientX - developerDragState.x}px`;
    developerPanel.style.top = `${developerDragState.top + event.clientY - developerDragState.y}px`;
    clampDeveloperPanel();
  });
  function stopDeveloperDragging(event) {
    if (!developerDragState || event.pointerId !== developerDragState.pointerId) return;
    if (developerDragHandle.hasPointerCapture(event.pointerId)) developerDragHandle.releasePointerCapture(event.pointerId);
    developerDragState = null;
    developerDragHandle.classList.remove("is-dragging");
  }
  developerDragHandle?.addEventListener("pointerup", stopDeveloperDragging);
  developerDragHandle?.addEventListener("pointercancel", stopDeveloperDragging);
  developerPanel.querySelectorAll(".developer-section").forEach((section) => section.addEventListener("toggle", clampDeveloperPanel));
  setupToggle?.addEventListener("click", () => setSetupMode(!setupMode));
  setupExport?.addEventListener("click", exportSetup);
  setupImport?.addEventListener("click", importSetup);
  terrainEditToggle?.addEventListener("click", () => setTerrainMode(!terrainMode));
  terrainBrushLand?.addEventListener("click", () => setTerrainBrush("land"));
  terrainBrushSea?.addEventListener("click", () => setTerrainBrush("sea"));
  terrainExport?.addEventListener("click", exportTerrainCode);
  terrainCopy?.addEventListener("click", async () => {
    if (!terrainCodeOutput.value) return;
    try {
      await navigator.clipboard.writeText(terrainCodeOutput.value);
      terrainEditMessage.textContent = "Terrain code copied. Paste it into our chat.";
    } catch {
      terrainCodeOutput.select();
      terrainEditMessage.textContent = "Select and copy the terrain code, then paste it into our chat.";
    }
  });
  map.addEventListener("pointerover", (event) => {
    if (terrainMode && event.buttons === 2) paintTerrain(event.target.closest(".hex-cell")?.dataset.cell);
  });
  mapSelector?.addEventListener("change", () => changeMap(mapSelector.value));
  developerAdd.addEventListener("click", beginPlacement);
  developerUnitLists.addEventListener("click", (event) => {
    const button = event.target.closest("[data-delete-unit]");
    if (button) deleteUnit(button.dataset.deleteUnit);
    const sunkShip = event.target.closest("[data-inspect-sunk]");
    if (sunkShip) {
      const ship = shipTypes.find((entry) => entry.id === sunkShip.dataset.inspectSunk);
      if (ship) showSunkDetails(ship);
    }
  });
  bindTouchControls();
  viewport.addEventListener("contextmenu", (event) => event.preventDefault());
  viewport.addEventListener("wheel", (event) => {
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
    const notches = Math.max(-3, Math.min(3, pixels / 100));
    setScale(scale * ZOOM_FACTOR ** -notches, { cursor: event });
  }, { passive: false });
  viewport.addEventListener("keydown", (event) => {
    if (event.key === "+" || event.key === "=") setScale(scale * ZOOM_FACTOR);
    else if (event.key === "-") setScale(scale / ZOOM_FACTOR);
    else if (event.key === "0") resetView();
    else if (event.key === "Escape") deselectUnit();
  });
  viewport.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch" || !event.isPrimary || event.button !== 0 || event.target.closest(".map-unit")) return;
    const maxLeft = viewport.scrollWidth - viewport.clientWidth;
    const maxTop = viewport.scrollHeight - viewport.clientHeight;
    dragState = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      scrollLeft: viewport.scrollLeft, scrollTop: viewport.scrollTop, maxLeft, maxTop, moved: false
    };
  });
  viewport.addEventListener("pointermove", (event) => {
    const drag = dragState;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const deltaX = event.clientX - drag.x;
    const deltaY = event.clientY - drag.y;
    const threshold = event.pointerType === "mouse" ? 2 : 5;
    if (!drag.moved && Math.abs(deltaX) + Math.abs(deltaY) >= threshold) {
      drag.moved = true;
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add("is-dragging");
    }
    if (!drag.moved) return;
    const { left, top } = panPosition(drag, event.clientX, event.clientY);
    // Use the viewport's scroll layer instead of moving the entire scaled map.
    viewport.scrollTo(left, top);
  });
  viewport.addEventListener("pointerup", stopDragging);
  viewport.addEventListener("pointercancel", stopDragging);
  viewport.addEventListener("lostpointercapture", stopDragging);
  viewport.addEventListener("pointerleave", (event) => {
    if (!dragState?.moved) stopDragging(event);
  });
  window.addEventListener("resize", () => { setScale(scale); clampDetailPanel(); clampDeveloperPanel(); });

  developerType.innerHTML = [...unitTemplates.entries()]
    .map(([templateId, ship]) => `<option value="${templateId}">${templateId.startsWith("uss-") ? ship.label : `${ship.code} · ${ship.label}`}</option>`)
    .join("");
  if (trainingBattle) {
    buildTrainingLand();
    renderMap();
    resetView();
    mapSummary.textContent = `Training Waters · ${TRAINING_MAP.kilometers} × ${TRAINING_MAP.kilometers} km · ${COLUMNS} × ${ROWS} hexes`;
    recordEvent(vsMode ? "VS mode loaded. Green phase goes first." : "Training Waters loaded. Locate the concealed enemy ships.");
  } else {
    changeMap("northern-lights", false);
  }
  refreshPhaseUI();
  window.addEventListener("pointerdown", playEnterMatch, true);
  window.addEventListener("keydown", playEnterMatch, true);
  playEnterMatch();
})();
