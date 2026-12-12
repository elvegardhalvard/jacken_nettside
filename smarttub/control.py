"""Same-origin temperature changes for the local Nginx site."""

import asyncio
from datetime import datetime, timezone
import logging
import math
from pathlib import Path

import aiohttp
from aiohttp import web

from poll import connect_spa, snapshot_from, write_snapshot


class ControlRejected(Exception):
    pass


class ConfirmationPending(Exception):
    pass


def temperature_limits(status):
    prefix = {"LOW": "low", "HIGH": "high"}.get(status.get("tempRange"))
    if prefix is None:
        raise ControlRejected("Badets temperaturmodus er ukjent.")
    limits = [status.get(prefix + "Range" + edge + "Temp") for edge in ("Low", "High")]
    if any(type(value) not in (int, float) or not math.isfinite(value) for value in limits):
        raise ControlRejected("Badets temperaturgrenser er utilgjengelige.")
    low_f, high_f = limits
    # These SmartTub limit fields use Fahrenheit even for a Celsius display.
    low_c = math.ceil((low_f - 32) * 10 / 9) / 2
    high_c = min(40, math.floor((high_f - 32) * 10 / 9) / 2)
    if low_c > high_c:
        raise ControlRejected("Badets temperaturgrenser er ugyldige.")
    return low_c, high_c


async def change_target(target):
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=18)) as session:
        spa = await connect_spa(session)
        before = (await spa.get_status()).properties
        if before.get("online") is not True:
            raise ControlRejected("Badet er frakoblet. Ingen endring ble sendt.")
        if before.get("displayTemperatureFormat") != "CELSIUS":
            raise ControlRejected("Temperaturstyring krever Celsius på spaets display.")
        low, high = temperature_limits(before)
        if not low <= target <= high:
            raise ControlRejected(f"Velg en temperatur mellom {low:g} og {high:g} °C.")
        if before.get("setTemperature") == target:
            return snapshot_from(before)
        try:
            await spa.set_temperature(target)
        except RuntimeError as error:
            # This library timeout follows a successful PATCH.
            if str(error) != "State change not reflected within timeout period":
                raise

        try:
            for attempt in range(4):
                if attempt:
                    await asyncio.sleep(2)
                after = (await asyncio.wait_for(spa.get_status(), timeout=3)).properties
                if after.get("online") is True and after.get("setTemperature") == target:
                    return snapshot_from(after)
        except (aiohttp.ClientError, asyncio.TimeoutError) as error:
            raise ConfirmationPending from error
        raise ConfirmationPending


def failure(status, message):
    return web.json_response({"message": message}, status=status)


async def handle_temperature(request):
    scheme = request.headers.get("X-Forwarded-Proto")
    origin = scheme + "://" + request.host if scheme in ("http", "https") else None
    if origin is None or request.headers.get("Origin") != origin:
        return failure(403, "Åpne Kontroller direkte fra Highjacken-nettsiden.")
    if request.content_type != "application/json":
        return failure(415, "Forespørselen må bruke JSON.")
    try:
        payload = await request.json()
        target = payload.get("targetC") if isinstance(payload, dict) else None
    except ValueError:
        return failure(400, "Ugyldig temperatur.")
    if type(target) not in (int, float) or not 0 <= target <= 40 or target * 2 % 1:
        return failure(400, "Velg en temperatur i trinn på 0,5 °C, maksimalt 40 °C.")
    lock = request.app["temperature_lock"]
    if lock.locked():
        return failure(409, "En temperaturendring pågår allerede.")
    async with lock:
        requested_at = datetime.now(timezone.utc).isoformat()
        try:
            snapshot = await asyncio.wait_for(change_target(target), timeout=50)
        except ConfirmationPending:
            return web.json_response(
                {"pending": True, "requestedAt": requested_at}, status=202,
            )
        except ControlRejected as error:
            return failure(422, str(error))
        except Exception:
            return failure(502, "Kunne ikke bekrefte endringen. Sjekk måltemperaturen i appen før du prøver igjen.")
        try:
            write_snapshot(Path("/var/www/html/spa-data/status.json"), snapshot)
        except OSError:
            pass
        return web.json_response(snapshot)


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    app = web.Application(client_max_size=1024)
    async def initialize(app):
        app["temperature_lock"] = asyncio.Lock()

    app.on_startup.append(initialize)
    app.router.add_post("/api/spa/temperature", handle_temperature)
    web.run_app(app, host="127.0.0.1", port=8765, access_log=None, print=None)
