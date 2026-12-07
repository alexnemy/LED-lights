"""Loopback-only bridge from Album Glow to one Govee light."""

import argparse
import hmac
import ipaddress
import json
import socket
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ORIGIN = "https://album-glow.vercel.app"
PORT = 18741


def packets(command):
    if not isinstance(command, dict) or command.keys() - {"on", "mode", "value", "brightness"}:
        raise ValueError
    if "on" in command and command["on"] is not True:
        raise ValueError
    result = []
    if command.get("on"):
        result.append(("turn", {"value": 1}))
    if "mode" in command or "value" in command:
        mode, value = command.get("mode"), command.get("value")
        if type(value) is not int:
            raise ValueError
        if mode == "white" and 2000 <= value <= 9000:
            color, kelvin = (0, 0, 0), value
        elif mode == "color" and 1 <= value <= 0xFFFFFF:
            color, kelvin = (value >> 16, value >> 8 & 255, value & 255), 0
        else:
            raise ValueError
        result.append(("colorwc", {"color": dict(zip("rgb", color)), "colorTemInKelvin": kelvin}))
    if "brightness" in command:
        level = command["brightness"]
        if type(level) is not int or not 1 <= level <= 100:
            raise ValueError
        result.append(("brightness", {"value": level}))
    if not result:
        raise ValueError
    return result


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, result=None):
        self.send_response(status)
        if self.headers.get("Origin") == ORIGIN:
            self.send_header("Access-Control-Allow-Origin", ORIGIN)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        if result is not None:
            self.wfile.write(json.dumps(result).encode())

    def allowed(self):
        return (self.path == "/ceiling-light" and self.headers.get("Origin") == ORIGIN
                and self.headers.get("Host") == f"127.0.0.1:{PORT}")

    def authenticated(self):
        return self.allowed() and hmac.compare_digest(
            self.headers.get("Authorization", "").encode(), self.server.authorization
        )

    def do_OPTIONS(self):
        self.respond(204 if self.allowed() else 403)

    def do_GET(self):
        if not self.authenticated():
            self.respond(403)
            return
        self.respond(200, {"ok": True})

    def do_POST(self):
        if not self.authenticated():
            self.respond(403)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 1 <= length <= 512 or self.headers.get_content_type() != "application/json":
                raise ValueError
            commands = packets(json.loads(self.rfile.read(length)))
        except (ValueError, OSError):
            self.respond(400)
            return
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as light:
                for name, data in commands:
                    payload = json.dumps({"msg": {"cmd": name, "data": data}}).encode()
                    light.sendto(payload, (self.server.light_ip, 4003))
        except OSError:
            self.respond(502)
            return
        self.respond(200, {"ok": True})

    def setup(self):
        self.request.settimeout(2)
        super().setup()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("light_ip")
    parser.add_argument("token_file", type=Path)
    args = parser.parse_args()
    address = ipaddress.IPv4Address(args.light_ip)
    if not any(address in ipaddress.IPv4Network(network) for network in
               ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
        parser.error("Use the ceiling light's private IPv4 address.")
    token = args.token_file.read_text().strip()
    if len(token) < 32 or not token.isascii():
        parser.error("The local key must contain at least 32 ASCII characters.")
    with HTTPServer(("127.0.0.1", PORT), Handler) as server:
        server.light_ip = str(address)
        server.authorization = ("Bearer " + token).encode()
        print("Album Glow local Ceiling Light helper is ready.", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
