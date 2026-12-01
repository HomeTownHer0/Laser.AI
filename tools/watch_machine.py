"""Step 1 learning tool: connect to the simulated machine and print what it sends.

Read-only. It only listens; it never writes to the machine.
Usage: python tools/watch_machine.py [seconds]   (default 60)
"""
import asyncio
import sys
from datetime import datetime

from asyncua import Client

URL = "opc.tcp://127.0.0.1:50000"
TRUMPF_NS = "http://trumpf.com/TRUMPF-Interfaces/"

# Signals to watch: node ID -> plain-English name
SIGNALS = {
    "32": "Program name",
    "35.Running": "Program running",
    "35.Stopped": "Program stopped",
    "35.Ended": "Program finished",
    "59": "Beam-on time this program",
    "43.NetRunTime": "Net run time this program",
}


def now():
    return datetime.now().strftime("%H:%M:%S")


class Printer:
    """Called by the OPC UA library whenever a signal changes or a message arrives."""

    def datachange_notification(self, node, value, data):
        name = SIGNALS.get(node.nodeid.Identifier, node.nodeid.Identifier)
        print(f"{now()}  SIGNAL   {name:28} = {value}", flush=True)

    def event_notification(self, event):
        msg = getattr(event, "Message", None)
        text = msg.Text if msg is not None else "?"
        print(f"{now()}  MESSAGE  severity {getattr(event, 'Severity', '?'):<4} {text}", flush=True)


async def main(seconds):
    async with Client(URL) as client:
        idx = (await client.get_namespace_array()).index(TRUMPF_NS)
        print(f"{now()}  Connected to {URL}\n", flush=True)
        sub = await client.create_subscription(500, Printer())
        await sub.subscribe_data_change([client.get_node(f"ns={idx};s={k}") for k in SIGNALS])
        await sub.subscribe_events(client.get_node(f"ns={idx};s=179"))
        await asyncio.sleep(seconds)


if __name__ == "__main__":
    asyncio.run(main(int(sys.argv[1]) if len(sys.argv) > 1 else 60))
