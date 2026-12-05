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
  "7190021":  { text: "Cutting air dropped below 5 bar, then nitrogen fell", source: "shop supply" },
  "7190027":  { text: "Machine compressed air too low", source: "shop supply" },
  "7090007":  { text: "Nitrogen dropped below 27 bar", source: "shop supply" },
  "7190007":  { text: "Nitrogen dropped below 11 bar", source: "shop supply" },
  "7054217":  { text: "Unloading station was not ready to take the part", source: "handling" },
  "70104":    { text: "Height control drove the Z axis onto its lower limit", source: "machine" },
  "10621":    { text: "Z axis resting on its lower software limit", source: "machine" },
};

export function plainCause(alarmNumber: string | null, machineText: string | null): PlainCause | null {
  if (alarmNumber && PLAIN_CAUSES[alarmNumber]) return PLAIN_CAUSES[alarmNumber];
  if (machineText) return { text: machineText, source: "machine" };
  return null;
}
