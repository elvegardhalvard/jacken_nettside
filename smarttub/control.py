"""Same-origin temperature changes for the local Nginx site."""

import asyncio
from datetime import datetime, timezone
import logging
from pathlib import Path

import aiohttp
from aiohttp import web

from poll import connect_spa, snapshot_from, temperature_limits, write_snapshot


LIGHT_COLORS = ("AQUA", "BLUE", "PURPLE", "RED", "YELLOW", "GREEN", "COLOR_WHEEL")


class ControlRejected(Exception):
    pass


class ConfirmationPending(Exception):
    pass


async def change_target(target):
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=18)) as session:
        spa = await connect_spa(session)
        before = (await spa.get_status()).properties
        if before.get("online") is not True:
            raise ControlRejected("Badet er frakoblet. Ingen endring ble sendt.")
        if before.get("displayTemperatureFormat") != "CELSIUS":
            raise ControlRejected("Temperaturstyring krever Celsius på spaets display.")
        try:
            low, high = temperature_limits(before)
        except ValueError as error:
            raise ControlRejected(str(error)) from error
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


def same_origin(request):
    scheme = request.headers.get("X-Forwarded-Proto")
    origin = scheme + "://" + request.host if scheme in ("http", "https") else None
    return origin is not None and request.headers.get("Origin") == origin


async def handle_temperature(request):
    if not same_origin(request):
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


async def equipment_devices(spa, kind):
    if kind == "lights":
        return {str(light.zone): light for light in await spa.get_lights()}
    return {str(pump.id): pump for pump in await spa.get_pumps() if pump.type.name == "JET"}


def equipment_status(kind, devices):
    if kind == "lights":
        return [
            {"id": identifier, "state": "OFF" if device.mode.name == "OFF" else "ON",
             "mode": device.mode.name}
            for identifier, device in devices.items()
        ]
    return [{"id": identifier, "state": device.state.name} for identifier, device in devices.items()]


def matches_light(reading, action):
    return reading["state"] == action if action in ("ON", "OFF") else reading["mode"] == action


async def equipment_operation(kind, change=None):
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12)) as session:
        spa = await connect_spa(session)
        status = (await spa.get_status()).properties
        online = status.get("online") is True
        devices = await equipment_devices(spa, kind)
        if change is None:
            return {"online": online, "devices": equipment_status(kind, devices)}

        identifier, action, expected = change
        if not online:
            raise ControlRejected("Spabadet er frakoblet.")
        device = devices.get(identifier)
        if device is None:
            raise ControlRejected("Fant ikke denne enheten på spabadet.")
        reading = equipment_status(kind, {identifier: device})[0]
        current = reading["state"]
        if current != expected:
            raise ControlRejected("Statusen har endret seg. Sjekk enheten og prøv igjen.")
        if kind == "lights" and matches_light(reading, action):
            return {"online": online, "devices": equipment_status(kind, devices)}

        if kind == "lights":
            # set_mode also polls fullStatus and requires an exact mode/intensity
            # match. Use the same PATCH, then validate via the lights endpoint.
            intensity = 0 if action == "OFF" else device.intensity or 50
            await spa.request("PATCH", f"lights/{device.zone}", {"mode": action, "intensity": intensity})
        else:
            try:
                await device.toggle()
            except RuntimeError as error:
                if str(error) != "State change not reflected within timeout period":
                    raise

        try:
            devices = await asyncio.wait_for(equipment_devices(spa, kind), timeout=5)
        except (aiohttp.ClientError, asyncio.TimeoutError) as error:
            raise ConfirmationPending from error
        except Exception as error:
            if kind != "lights":
                raise
            # SmartTub already accepted the PATCH. Let the browser read again.
            raise ConfirmationPending from error
        readings = equipment_status(kind, devices)
        reading = next((item for item in readings if item["id"] == identifier), None)
        if reading is None:
            raise ConfirmationPending
        confirmed = matches_light(reading, action) if kind == "lights" else reading["state"] != expected
        if not confirmed:
            raise ConfirmationPending
        return {"online": online, "devices": readings}


async def handle_equipment(request):
    kind = request.match_info["kind"]
    if request.method == "GET":
        try:
            return web.json_response(await asyncio.wait_for(equipment_operation(kind), timeout=40))
        except Exception:
            return failure(502, "SmartTub kunne ikke lese status for utstyret.")

    if not same_origin(request):
        return failure(403, "Åpne styringen fra Highjacken-nettsiden.")
    if request.content_type != "application/json":
        return failure(415, "Forespørselen må bruke JSON.")
    try:
        payload = await request.json()
        identifier, action, expected = (payload[key] for key in ("id", "action", "expected"))
    except (ValueError, TypeError, KeyError):
        return failure(400, "Ugyldig kommando.")
    allowed = ("ON", "OFF") + LIGHT_COLORS if kind == "lights" else ("NEXT",)
    states = ("ON", "OFF") if kind == "lights" else ("OFF", "LOW", "HIGH")
    if not isinstance(identifier, str) or action not in allowed or expected not in states:
        return failure(400, "Ugyldig kommando.")

    lock = request.app["temperature_lock"]
    if lock.locked():
        return failure(409, "En endring pågår allerede.")
    async with lock:
        try:
            result = await asyncio.wait_for(equipment_operation(kind, (identifier, action, expected)), timeout=50)
        except ControlRejected as error:
            return failure(422, str(error))
        except (ConfirmationPending, asyncio.TimeoutError):
            return web.json_response({"pending": True}, status=202)
        except Exception:
            return failure(502, "Kunne ikke bekrefte endringen. Sjekk status før du prøver igjen.")
        return web.json_response(result)


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    app = web.Application(client_max_size=1024)
    async def initialize(app):
        app["temperature_lock"] = asyncio.Lock()

    app.on_startup.append(initialize)
    app.router.add_post("/api/spa/temperature", handle_temperature)
    app.router.add_get("/api/spa/{kind:lights|jets}", handle_equipment)
    app.router.add_post("/api/spa/{kind:lights|jets}", handle_equipment)
    web.run_app(app, host="127.0.0.1", port=8765, access_log=None, print=None)
