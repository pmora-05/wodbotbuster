"""Pequeño estado persistente para no repetir acciones ni emails."""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path


class Estado:
    def __init__(self, ruta: Path):
        self.ruta = ruta
        try:
            self.datos: dict[str, str] = json.loads(ruta.read_text())
        except (OSError, ValueError):
            self.datos = {}

    def hecho(self, clave: str) -> bool:
        return clave in self.datos

    def marca(self, clave: str) -> None:
        self.datos[clave] = dt.datetime.now().isoformat(timespec="seconds")
        self._purga()
        self.ruta.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.ruta.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.datos, indent=1, sort_keys=True))
        tmp.replace(self.ruta)

    def _purga(self) -> None:
        limite = (dt.datetime.now() - dt.timedelta(days=30)).isoformat()
        self.datos = {k: v for k, v in self.datos.items() if v >= limite}
