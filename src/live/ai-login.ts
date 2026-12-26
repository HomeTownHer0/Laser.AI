// One-time: sign Claude Code in with your Claude account (subscription), so the dashboard
// can ask it to investigate faults without an API key.
// Run it with:  npm run ai:login
// It opens Claude Code. Follow the sign-in in your browser, then type /exit to come back.
import { spawn } from "node:child_process";
import { findClaudeBinary } from "./investigate.ts";

const bin = findClaudeBinary();
if (!bin) {
  console.log("Claude Code was not found on this computer. Install it from https://claude.com/claude-code and run this again.");
  process.exit(1);
}
console.log("Opening Claude Code. Sign in with your Claude account when it asks, then type /exit.\n");
const env = { ...process.env };
delete env.ANTHROPIC_API_KEY;
spawn(bin, ["/login"], { stdio: "inherit", env }).on("close", (code) => process.exit(code ?? 0));
