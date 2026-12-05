# TRUMPF's open-source machine demo server (Python), unchanged, in a box.
# It replays a real recording as a live OPC UA machine. Works on arm64 (Pi, Mac mini) and amd64.
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir asyncua==2.1.0 python-dateutil==2.9.0.post0
COPY vendor/OpcUaMachineTools/MachineDemoServer/Python/ /app/
# Which recording to play is chosen by mounting a ReplayConfiguration.xml (see compose.yml).
EXPOSE 50000
CMD ["python", "-u", "PythonMachineDemoServer.py"]
