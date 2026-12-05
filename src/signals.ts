// What each TRUMPF node id in the recording means.
// Taken from MachineNodeTree.xml in TRUMPF's open-source demo server.
// Node 275 is in the recording but not in that file, so its meaning is unknown.

export interface SignalInfo {
  path: string;
  dataType: string | null;
}

export const SIGNALS: Record<string, SignalInfo> = {
  "8": { path: "ProductionPlan/Status/CurrentProgram/Name", dataType: "String" },
  "13": { path: "ProductionPlan/Status/CurrentProgram/CurrentQuantity", dataType: "UInt32" },
  "14": { path: "ProductionPlan/Status/CurrentProgram/ProductionOrderIdentifier", dataType: "String" },
  "15": { path: "ProductionPlan/Status/CurrentProgram/ProductionPackageName", dataType: "String" },
  "16": { path: "ProductionPlan/Status/CurrentProgram/BatchNumber", dataType: "String" },
  "32": { path: "Machine/PartProgram/Name", dataType: "String" },
  "33": { path: "Machine/FeedrateOverride", dataType: "Int32" },
  "50": { path: "Machine/OperationStatus/Status/StartUp", dataType: "Boolean" },
  "51": { path: "Machine/OperationStatus/Status/SwitchedOn", dataType: "Boolean" },
  "52": { path: "Machine/OperationStatus/Status/ReadyForUse", dataType: "Boolean" },
  "53": { path: "Machine/OperationStatus/Status/Active", dataType: "Boolean" },
  "54": { path: "Machine/OperationStatus/Status/Interrupted", dataType: "Boolean" },
  "59": { path: "Machine/LaserTechnology/Laser1/Time/NetBeamOnTime", dataType: "UInt16" },
  "64": { path: "Machine/OperatingMode/Status/AutoMode", dataType: "Boolean" },
  "65": { path: "Machine/OperatingMode/Status/JogMode", dataType: "Boolean" },
  "66": { path: "Machine/OperatingMode/Status/MdaMode", dataType: "Boolean" },
  "70": { path: "Machine/StopConditions/Status/FeedHold", dataType: "Boolean" },
  "73": { path: "Machine/SafetyDevices/Status/LightBarrier1", dataType: "Boolean" },
  // Seen only in the TruLaser Center recording:
  "56": { path: "Machine/OperationStatus/Status/SwitchedOff", dataType: "Boolean" },
  "78": { path: "Machine/SafetyDevices/Status/SafetyDoor1", dataType: "Boolean" },
  "79": { path: "Machine/SafetyDevices/Status/SafetyDoor2", dataType: "Boolean" },
  "98": { path: "MessageList", dataType: "TsMachineMessage" },
  "147": { path: "Machine/PartProgram/TechnologyTables/SheetTechnologyList", dataType: "TsSheetTechnology" },
  "275": { path: "Unknown (node 275, not in the demo node tree)", dataType: null },
};

// Program status nodes come in two copies: 17.* (production plan) and 35.* (part program),
// and program times as 25.* and 43.*.
const STATUS_FLAGS = ["Running", "Stopped", "StoppedOperator", "StoppedMalfunction", "Aborted", "Ended", "Reentry"];
for (const flag of STATUS_FLAGS) {
  SIGNALS[`17.${flag}`] = { path: `ProductionPlan/Status/CurrentProgram/Status/${flag}`, dataType: "Boolean" };
  SIGNALS[`35.${flag}`] = { path: `Machine/PartProgram/Status/${flag}`, dataType: "Boolean" };
}
const TIME_FIELDS: Record<string, string> = {
  GrossRunTime: "UInt16",
  NetRunTime: "UInt16",
  NetProcessingTime: "UInt16",
  EstimatedProgramEndTime: "DateTime",
};
for (const [field, type] of Object.entries(TIME_FIELDS)) {
  SIGNALS[`25.${field}`] = { path: `ProductionPlan/Status/CurrentProgram/Time/${field}`, dataType: type };
  SIGNALS[`43.${field}`] = { path: `Machine/PartProgram/Time/${field}`, dataType: type };
}

export function signalInfo(nodeId: string): SignalInfo {
  return SIGNALS[nodeId] ?? { path: `Unknown (node ${nodeId})`, dataType: null };
}
