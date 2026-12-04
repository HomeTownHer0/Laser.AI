# Demo run: gas incident write-up and nitrogen order

Run on 4 Dec 2026. Claude read the data only through the `laser-data` connection (read-only)
and proposed the order through the `laser-orders` order pad. Times are UTC.

**Real data:** TRUMPF TruLaser recording, 9 March 2021, about 14.5 minutes (beam-on time, program
states, alarms). **Simulated data:** nitrogen stock, price, bundle life, delivery time, suppliers,
16 machine hours per day.

## Service write-up

**Machine:** TruLaser (TRUMPF demo recording)
**Program:** O_ABSTAND2, 9.9 mm stainless 1.4301, sheet 3000 x 1500 mm
**Incident:** 10:30:03 to 10:31:32 (89 s), compressed air and nitrogen

| Time | What happened |
| --- | --- |
| 10:29:12 | O_ABSTAND2 starts |
| 10:30:03 | Error 7190021: cutting gas (compressed air) input pressure below 5 bar |
| 10:30:08 | Warning 7090007: nitrogen input pressure below 27 bar |
| 10:30:09 | Error 7190027: machine compressed air too low. Program stopped by malfunction, feed hold on. 57 s into the program, 25 s beam-on |
| 10:30:46 | Program aborted |
| 10:31:20 | Error 7190007: nitrogen below 11 bar |
| 10:31:32 | All gas alarms clear (last second of the recording) |

**Finding:** the compressed-air supply dropped first, and the nitrogen supply followed within
5 seconds. The program stopped 6.8 s after the first gas alarm, at the same moment the machine
compressed-air alarm came on. Nitrogen kept falling after the stop, to below 11 bar.

**Limits:** the machine only reports when a pressure crosses a set point; there is no continuous
bar reading. The cause (empty bundle, regulator, line, compressor) cannot be seen in this data.

**Actions:**
1. Check the nitrogen supply (bundle level, regulator, line) before the next run.
2. Check the shop compressor and dryer for the compressed-air drop. Air is not ordered.
3. Reorder nitrogen (below).

## Nitrogen status (plain-code math, not the AI)

| Item | Value |
| --- | --- |
| Beam-on share (real) | 96 s of 872 s = 11.0 % |
| Beam-on per day (estimate) | 11.0 % x 16 h = 1.76 h |
| Use per day | 1.76 h / 30 h per bundle = 0.0587 bundles |
| Reorder point | 0.0587 x 2 days + 1 spare = 1.117 |
| On the shelf (simulated) | 1 bundle, about 17 days of use |
| Reorder? | Yes |

## Proposed order

| Field | Value |
| --- | --- |
| Order | ORD-0001-SIM-N2-BUNDLE |
| Item | 1 x nitrogen cylinder bundle (SIM-N2-BUNDLE) |
| Price | $380 (from the parts list) |
| Supplier | Simulated Supplier A (approved), invoice net 30 |
| Status | Waiting for approval (auto-ordering is off) |

Approve with: `npm run orders -- approve ORD-0001-SIM-N2-BUNDLE "Name"`
