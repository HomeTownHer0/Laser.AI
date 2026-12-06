// Plain-language one-liners for the alarms that explain stops, written the way a
// service tech would say them. Our own wording (not from TRUMPF), kept in code so it is
// the same every time. Alarms not listed here fall back to the machine's own message text.
//
// "source" says where to look first: shop supply, machine, handling (loading/unloading), or operator.

export interface PlainCause {
  text: string;
  source: "shop supply" | "machine" | "handling" | "operator";
}

export const PLAIN_CAUSES: Record<string, PlainCause> = {
  "7111286":  { text: "Operator pressed feed hold", source: "operator" },
  "7030001":  { text: "Pallet had to be unloaded before the pallet change", source: "handling" },
  "7110004":  { text: "Pallet infeed flap was open", source: "handling" },
  "7190021":  { text: "Cutting air dropped below 5 bar", source: "shop supply" },
  "7190027":  { text: "Machine compressed air too low", source: "shop supply" },
  "7090007":  { text: "Nitrogen dropped below 27 bar", source: "shop supply" },
  "7190007":  { text: "Nitrogen dropped below 11 bar", source: "shop supply" },
  "7054217":  { text: "Unloading station was not ready to take the part", source: "handling" },
  "70104":    { text: "Height control drove the Z axis onto its lower limit", source: "machine" },
  "10621":    { text: "Z axis resting on its lower software limit", source: "machine" },
  // Long or manual-style machine messages, in short plain words:
  "80102517": { text: "Fieldbus device not responding", source: "machine" },
  "80101807": { text: "Sorting flap safety switch reacted too slowly", source: "machine" },
  "7110160":  { text: "Unloading area light barrier triggered", source: "handling" },
  "7130050":  { text: "Axis 1 drive switched off", source: "machine" },
  "7130061":  { text: "Axis 1 drive enable missing", source: "machine" },
  "7115031":  { text: "Conveyor belt lubrication error", source: "machine" },
  "7120115":  { text: "Laser source did not respond on the fieldbus", source: "machine" },
  "70941":    { text: "Cutting settings not optimal for one contour", source: "machine" },
  "80200116": { text: "Waiting for laser processing to be enabled", source: "machine" },
  "7055000":  { text: "Sorting arm brake test running (axis RA1)", source: "machine" },
  "7055010":  { text: "Sorting arm brake test running (axis RA2)", source: "machine" },
  "7060000":  { text: "A parts-check light barrier was switched off by hand", source: "handling" },
  "7050107":  { text: "Scrap skeleton must be removed before loading", source: "handling" },
};

export function plainCause(alarmNumber: string | null, machineText: string | null): PlainCause | null {
  if (alarmNumber && PLAIN_CAUSES[alarmNumber]) return PLAIN_CAUSES[alarmNumber];
  if (machineText) return { text: machineText, source: "machine" };
  return null;
}
