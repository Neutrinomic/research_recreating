"""Receive Linux live-region messages on the isolated bus created by run.sh."""
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

directory = Path(os.environ["MDX_READER_DIR"])
if str(directory / "runtime") != os.environ.get("XDG_RUNTIME_DIR") or not os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
    sys.exit("Use the disposable session runner")
Atspi.init()
events = (directory / "events.jsonl").open("x", encoding="utf-8")


def speak(text):
    # Read each live insertion once, including repetitions. Keep the stream
    # off the desktop audio device. Log only the size and digest of the PCM.
    wave = subprocess.run([os.environ["ESPEAK"], "--stdout", "-v", "en", "--stdin"],
                          input=text.encode(), check=True, capture_output=True, timeout=5).stdout
    if (wave[:4], wave[8:12], wave[36:40]) != (b"RIFF", b"WAVE", b"data"):
        raise ValueError("Unexpected eSpeak NG stream")
    pcm = wave[44:]
    if len(pcm) < 10_000 or not any(pcm):
        raise ValueError("No speech rendered")
    return {"bytes": len(pcm), "sha256": sha256(pcm).hexdigest()}


def receive(event, _):
    if not isinstance(event.any_data, str) or not event.any_data.strip():
        return
    try:
        attrs = event.source.get_attributes()
        live = attrs.get("container-live", attrs.get("live"))
        if event.type.startswith("object:announcement") or live in ("polite", "assertive"):
            row = dict(kind=event.type, id=attrs.get("id"), live=live, role=attrs.get("xml-roles"),
                       text=event.any_data, audio=speak(event.any_data))
            events.write(json.dumps(row, ensure_ascii=False) + "\n")
            events.flush()
    except Exception as error:
        # Keep a missed update visible to the caller, even during navigation.
        events.write(json.dumps(dict(error=str(error))) + "\n")
        events.flush()


listener = Atspi.EventListener.new(receive, None)
for signal in ("object:text-changed:insert", "object:announcement"):
    if not listener.register(signal):
        sys.exit(f"Could not subscribe to {signal}")
(directory / "ready").touch()
Atspi.event_main()
