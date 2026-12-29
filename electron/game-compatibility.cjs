// Transparent split tunneling only. The core matches each ordinary outgoing flow
// by its existing PROCESS-NAME rule; there is no process injection, evasion,
// anti-cheat inspection, polling or system-wide tunnel switching.
const GAME_PROCESSES = Object.freeze([
  ['Counter-Strike 2', 'cs2.exe'],
  ['Fortnite', 'FortniteClient-Win64-Shipping.exe'],
  ['VALORANT', 'VALORANT-Win64-Shipping.exe'],
  ['Apex Legends', 'r5apex.exe'],
  ['Overwatch', 'Overwatch.exe'],
  ['PUBG', 'TslGame.exe'],
  ['Rainbow Six Siege', 'RainbowSix.exe'],
  ['Rocket League', 'RocketLeague.exe'],
  ['GTA V', 'GTA5.exe'],
  ['Rust', 'RustClient.exe'],
]);
function gameCompatibilityRules(settings, ...ruleSets) {
  if (settings?.gameCompatibility !== true || settings?.tun !== true) return [];
  // An explicit app assignment is authoritative, even if its action is "rules",
  // or a dynamic policy has temporarily changed the effective route.
  const assigned = new Set(ruleSets.flat().map(rule => String(rule?.process || '').toLowerCase()));
  return GAME_PROCESSES.filter(([, process]) => !assigned.has(process.toLowerCase()))
    .map(([, process]) => `PROCESS-NAME,${process},DIRECT`);
}
// Show only already-observed native traffic using an eligible game rule.
// Do not enumerate running processes or claim that an idle game is connected.
function activeGameNames(connections, eligibleRules, appliedRules) {
  const configured = new Set(appliedRules);
  const names = new Map(GAME_PROCESSES.map(([name, process]) => [process.toLowerCase(), name]));
  const eligible = new Set(eligibleRules.filter(rule => configured.has(rule))
    .map(rule => rule.split(',')[1].toLowerCase()));
  const active = new Set();
  for (const connection of connections) {
    const process = connection?.process?.toLowerCase();
    const observation = connection?.observation;
    if (eligible.has(process) && observation?.kind === 'direct' &&
        String(observation.rule || '').toLowerCase() === 'processname' &&
        String(observation.rulePayload || '').toLowerCase() === process) active.add(names.get(process));
  }
  return GAME_PROCESSES.map(([name]) => name).filter(name => active.has(name));
}
module.exports = { GAME_PROCESSES, gameCompatibilityRules, activeGameNames };
