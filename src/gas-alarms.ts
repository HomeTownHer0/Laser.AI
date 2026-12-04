// The gas pressure alarms we know about, by TRUMPF alarm number.
// These are the four found in the TruLaser recording. Add more here as we see them.
// (80000108 "Gas flushing is active" is normal operation, so it is not listed.)

export interface GasAlarm {
  gas: "compressed air" | "nitrogen";
  label: string;
}

export const GAS_ALARMS: Record<string, GasAlarm> = {
  "7190021": { gas: "compressed air", label: "Cutting gas (compressed air) below 5 bar" },
  "7190027": { gas: "compressed air", label: "Machine compressed air too low" },
  "7090007": { gas: "nitrogen", label: "Nitrogen below 27 bar (warning)" },
  "7190007": { gas: "nitrogen", label: "Nitrogen below 11 bar (error)" },
};
