"""Fetch SmartTub control status and detailed readings for the LAN site."""

import asyncio
from datetime import datetime, timezone
import json
import logging
import math
import os
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile

import aiohttp
from smarttub import SmartTub


def celsius(value, unit):
    if type(value) not in (int, float) or not math.isfinite(value):
        return None
    if unit == "CELSIUS":
        return value
    if unit == "FAHRENHEIT":
        return round((value - 32) * 5 / 9, 1)
    return None


def temperature_limits(status):
    prefix = {"LOW": "low", "HIGH": "high"}.get(status.get("tempRange"))
    if prefix is None:
        raise ValueError("Badets temperaturmodus er ukjent.")
    limits = [status.get(prefix + "Range" + edge + "Temp") for edge in ("Low", "High")]
    if any(type(value) not in (int, float) or not math.isfinite(value) for value in limits):
        raise ValueError("Badets temperaturgrenser er utilgjengelige.")
    low_f, high_f = limits
    # These SmartTub limit fields use Fahrenheit even for a Celsius display.
    low_c = math.ceil((low_f - 32) * 10 / 9) / 2
    high_c = min(40, math.floor((high_f - 32) * 10 / 9) / 2)
    if low_c > high_c:
        raise ValueError("Badets temperaturgrenser er ugyldige.")
    return low_c, high_c


def snapshot_from(status):
    water = status.get("water") or {}
    unit = status.get("displayTemperatureFormat")
    low = high = None
    if unit == "CELSIUS":
        try:
            low, high = temperature_limits(status)
        except ValueError:
            pass
    return {
        "minTargetC": low,
        "maxTargetC": high,
        "waterC": celsius(water.get("temperature"), unit),
        "targetC": celsius(status.get("setTemperature"), unit),
        "heater": status.get("heater"),
        "online": status.get("online"),
        "waterMeasuredAt": water.get("temperatureLastUpdated"),
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
    }


async def connect_spa(session):
    client = SmartTub(session)
    await client.login(os.environ["SMARTTUB_EMAIL"], os.environ["SMARTTUB_PASSWORD"])
    account = await client.get_account()
    spas = await account.get_spas()
    if len(spas) != 1:
        raise RuntimeError("SmartTub-kontoen må ha nøyaktig ett registrert bad.")
    return spas[0]


async def fetch():
    timeout = aiohttp.ClientTimeout(total=25)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        spa = await connect_spa(session)
        status = await spa.get_status()
        raw = status.properties
        snapshot = snapshot_from(raw)
        equipment = await asyncio.gather(
            *(optional_read(spa, path, key) for path, key in (
                ("pumps", "pumps"), ("lights", "lights"), ("errors", "content"),
            ))
        )
        details = dict(raw)
        for key, value in zip(("pumps", "lights", "errors"), equipment):
            if isinstance(value, list) and details.get(key) is None:
                details[key] = value
        return snapshot, {"fetchedAt": snapshot["fetchedAt"], "data": non_null(details)}


async def optional_read(spa, path, key):
    try:
        response = await asyncio.wait_for(spa.request("GET", path), timeout=6)
        return response.get(key)
    except Exception as error:
        # The supplementary endpoints can fail independently of the main status.
        print(f"SmartTub: kunne ikke hente {path} ({error.__class__.__name__})", file=sys.stderr)
        return None


def non_null(value):
    if isinstance(value, dict):
        return {key: non_null(item) for key, item in value.items() if item is not None}
    if isinstance(value, list):
        return [non_null(item) for item in value if item is not None]
    # A non-finite number is unavailable and is not valid JSON.
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def write_snapshot(path, snapshot):
    temp_path = None
    try:
        with NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as file:
            temp_path = Path(file.name)
            json.dump(snapshot, file, allow_nan=False)
            file.write("\n")
        temp_path.chmod(0o644)
        temp_path.replace(path)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


if __name__ == "__main__":
    # The library can log full responses at debug level. Keep logs free of payloads.
    logging.disable(logging.CRITICAL)
    stage = "henting av status"
    try:
        snapshot, details = asyncio.run(asyncio.wait_for(fetch(), timeout=55))
        path = Path(sys.argv[1])
        stage = "lagring av status.json"
        write_snapshot(path, snapshot)
        stage = "lagring av details.json"
        write_snapshot(path.with_name("details.json"), details)
    except Exception as error:
        reason = error.__class__.__name__
        if isinstance(error, aiohttp.ClientResponseError):
            reason += " (HTTP " + str(error.status) + ")"
        sys.exit(f"SmartTub-status kunne ikke oppdateres under {stage}: {reason}")
