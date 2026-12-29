"""Development only: a local SMTP server that accepts every message and saves it as an .eml
file instead of delivering it, so the relay can be tested end to end without sending mail.

    python smtp_sink.py <folder> [port]      (default port 8025)
Then run the relay with SMTP_HOST=127.0.0.1 SMTP_PORT=8025 SMTP_SECURITY=none.
"""
import os
import sys
import time

from aiosmtpd.controller import Controller


class Save:
    def __init__(self, folder):
        self.folder = folder

    async def handle_DATA(self, server, session, envelope):
        name = os.path.join(self.folder, "%d_%s.eml" % (int(time.time() * 1000), envelope.rcpt_tos[0].replace("@", "_at_")))
        with open(name, "wb") as f:
            f.write(envelope.original_content or envelope.content)
        print("saved", name, len(envelope.content), "bytes", flush=True)
        return "250 OK"


if __name__ == "__main__":
    folder = sys.argv[1]
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8025
    os.makedirs(folder, exist_ok=True)
    c = Controller(Save(folder), hostname="127.0.0.1", port=port, data_size_limit=64 << 20)
    c.start()
    print("smtp sink on 127.0.0.1:%d -> %s" % (port, folder), flush=True)
    try:
        while True:
            time.sleep(3600)
    finally:
        c.stop()
