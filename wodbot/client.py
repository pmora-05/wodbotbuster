"""Cliente HTTP de WodBuster.

WodBuster no tiene API pública: este cliente imita lo que hace su web
(inicio de sesión ASP.NET y llamadas a /athlete/handlers/*.ashx).
Si WodBuster cambia su web, aquí es donde habrá que tocar.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import re
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

import requests
from bs4 import BeautifulSoup

log = logging.getLogger(__name__)

LOGIN_URL = "https://wodbuster.com/account/login.aspx"
ROAD_TO_BOX_URL = "https://wodbuster.com/account/roadtobox.aspx"
HEADERS = {
    "User-Agent": ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
                   "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
    "Accept-Language": "es-ES,es;q=0.9",
}

# Valores de TipoEstado conocidos en la respuesta de LoadClass
ESTADO_RESERVADA = "Borrable"      # ya estás apuntado (se puede borrar)
ESTADO_CAMBIABLE = "Cambiable"     # tienes otra clase ese día: reservar = mover


class WodBusterError(Exception):
    pass


class LoginError(WodBusterError):
    pass


class SesionCaducada(WodBusterError):
    pass


@dataclass
class Clase:
    id: int
    fecha: dt.date
    hora: dt.time
    nombre: str
    plazas: int
    ocupadas: int
    estado: str
    raw: dict = field(repr=False, default_factory=dict)

    @property
    def reservada(self) -> bool:
        return self.estado == ESTADO_RESERVADA

    @property
    def llena(self) -> bool:
        return not self.reservada and self.plazas > 0 and self.ocupadas >= self.plazas

    @property
    def libres(self) -> int:
        return max(0, self.plazas - self.ocupadas)

    def describe(self) -> str:
        return f"{self.nombre} {self.fecha.strftime('%d/%m/%Y')} {self.hora.strftime('%H:%M')}"


@dataclass
class Dia:
    fecha: dt.date
    clases: list[Clase]
    publicado: bool
    segundos_hasta_publicacion: Optional[float] = None
    primera_hora_publicacion: Optional[str] = None
    raw: dict = field(repr=False, default_factory=dict)


@dataclass
class Resultado:
    ok: bool
    mensaje: str = ""
    raw: dict = field(repr=False, default_factory=dict)


def ticks(fecha: dt.date) -> int:
    """WodBuster identifica cada día por el epoch de su medianoche en UTC."""
    return int(dt.datetime.combine(fecha, dt.time.min, tzinfo=dt.timezone.utc).timestamp())


def _parse_hora(texto: str) -> dt.time:
    for formato in ("%H:%M:%S", "%H:%M"):
        try:
            return dt.datetime.strptime(texto.strip(), formato).time()
        except ValueError:
            pass
    raise WodBusterError(f"Hora inesperada en la respuesta de WodBuster: {texto!r}")


def parse_dia(fecha: dt.date, data: dict) -> Dia:
    clases = []
    for franja in data.get("Data") or []:
        hora = _parse_hora(franja.get("Hora", "00:00:00"))
        for item in franja.get("Valores") or []:
            valor = item.get("Valor") or {}
            if valor.get("Id") is None:
                continue
            nombre = (valor.get("Nombre") or item.get("Nombre") or valor.get("NombreE")
                      or item.get("NombreE") or "Clase").strip()
            clases.append(Clase(
                id=valor["Id"], fecha=fecha, hora=hora, nombre=nombre,
                plazas=int(valor.get("Plazas") or 0),
                ocupadas=len(valor.get("AtletasEntrenando") or []),
                estado=item.get("TipoEstado") or "", raw=item,
            ))
    return Dia(
        fecha=fecha, clases=clases, publicado=bool(data.get("Data")),
        segundos_hasta_publicacion=data.get("SegundosHastaPublicacion"),
        primera_hora_publicacion=data.get("PrimeraHoraPublicacion"),
        raw=data,
    )


class WodBusterClient:
    def __init__(self, box_url: str, usuario: str, password: str,
                 ruta_cookies: Optional[Path] = None, timeout: float = 10):
        self.box_url = box_url.rstrip("/")
        self.usuario = usuario
        self._password = password
        self.ruta_cookies = ruta_cookies
        self.timeout = timeout
        self.id_atleta: Optional[str] = None
        self._lock = threading.Lock()
        self.session = self._nueva_sesion()
        self._carga_cookies()

    # ------------------------------------------------------------------ sesión
    @staticmethod
    def _nueva_sesion() -> requests.Session:
        s = requests.Session()
        s.headers.update(HEADERS)
        adapter = requests.adapters.HTTPAdapter(pool_connections=4, pool_maxsize=8)
        s.mount("https://", adapter)
        return s

    def _carga_cookies(self) -> None:
        if self.ruta_cookies and self.ruta_cookies.exists():
            try:
                for c in json.loads(self.ruta_cookies.read_text()):
                    self.session.cookies.set(c["name"], c["value"], domain=c.get("domain"), path=c.get("path", "/"))
            except (ValueError, KeyError):
                log.warning("No pude leer las cookies guardadas; iniciaré sesión de nuevo")

    def _guarda_cookies(self) -> None:
        if not self.ruta_cookies:
            return
        self.ruta_cookies.parent.mkdir(parents=True, exist_ok=True)
        cookies = [{"name": c.name, "value": c.value, "domain": c.domain, "path": c.path}
                   for c in self.session.cookies]
        self.ruta_cookies.write_text(json.dumps(cookies))
        try:
            self.ruta_cookies.chmod(0o600)
        except OSError:
            pass

    def asegura_sesion(self) -> None:
        """Comprueba que la sesión sirve; si no, inicia sesión con usuario y contraseña."""
        with self._lock:
            if self.session.cookies:
                r = self.session.get(f"{self.box_url}/user/", allow_redirects=False, timeout=self.timeout)
                if r.status_code == 200:
                    self._extrae_id_atleta(r.text)
                    return
            self._login()

    def login(self) -> None:
        with self._lock:
            self._login()

    def _login(self) -> None:
        if not self._password:
            raise LoginError("Falta la contraseña de WodBuster")
        log.info("Iniciando sesión en WodBuster")
        self.session = self._nueva_sesion()
        r = self.session.get(LOGIN_URL, timeout=self.timeout)
        soup = BeautifulSoup(r.text, "html.parser")
        try:
            viewstatec = soup.find(id="__VIEWSTATEC")["value"]
            eventvalidation = soup.find(id="__EVENTVALIDATION")["value"]
            csrf = soup.find(id="CSRFToken")["value"]
        except (TypeError, KeyError) as e:
            raise WodBusterError("WodBuster no devolvió el formulario de login "
                                 "(¿protección de Cloudflare o cambio en la web?)") from e

        r = self._post_login(viewstatec, eventvalidation, csrf, {
            "ctl00$ctl00$body$ctl00": "ctl00$ctl00$body$ctl00|ctl00$ctl00$body$body$CtlLogin$CtlAceptar",
            "ctl00$ctl00$body$body$CtlLogin$IoTri": "",
            "ctl00$ctl00$body$body$CtlLogin$IoTrg": "",
            "ctl00$ctl00$body$body$CtlLogin$IoTra": "",
            "ctl00$ctl00$body$body$CtlLogin$IoEmail": self.usuario,
            "ctl00$ctl00$body$body$CtlLogin$IoPassword": self._password,
            "ctl00$ctl00$body$body$CtlLogin$cIoUid": "",
            "ctl00$ctl00$body$body$CtlLogin$CtlAceptar": "Aceptar\n",
        })
        if 'class="Warning"' in r.text:
            raise LoginError("WodBuster rechazó el usuario o la contraseña")

        # Segundo paso: "confiar en este dispositivo" (evita pedir login a menudo)
        if "__VIEWSTATEC" in r.text:
            self._post_login(self._valor_async(r.text, "__VIEWSTATEC"),
                             self._valor_async(r.text, "__EVENTVALIDATION"), csrf, {
                "ctl00$ctl00$body$ctl00": "ctl00$ctl00$body$ctl00|ctl00$ctl00$body$body$CtlConfiar$CtlSeguro",
                "ctl00$ctl00$body$body$CtlConfiar$dispositivo": "CtlSeguro",
            })

        r = self.session.get(f"{self.box_url}/user/", allow_redirects=True, timeout=self.timeout)
        if "login" in r.url.lower():
            self.session.get(ROAD_TO_BOX_URL, allow_redirects=True, timeout=self.timeout)
            r = self.session.get(f"{self.box_url}/user/", allow_redirects=True, timeout=self.timeout)
            if "login" in r.url.lower():
                raise LoginError("Sesión iniciada, pero no tengo acceso a ese box. Revisa 'box_url'.")
        self._extrae_id_atleta(r.text)
        self._guarda_cookies()
        log.info("Sesión iniciada correctamente")

    def _post_login(self, viewstatec, eventvalidation, csrf, extra) -> requests.Response:
        data = {
            "CSRFToken": csrf, "__EVENTTARGET": "", "__EVENTARGUMENT": "",
            "__VIEWSTATEC": viewstatec, "__VIEWSTATE": "", "__EVENTVALIDATION": eventvalidation,
            "__ASYNCPOST": "true", **extra,
        }
        r = self.session.post(LOGIN_URL, data=data, timeout=self.timeout)
        if r.status_code != 200:
            raise WodBusterError(f"Login: WodBuster respondió HTTP {r.status_code}")
        return r

    @staticmethod
    def _valor_async(texto: str, nombre: str) -> str:
        i = texto.index(nombre)
        return texto[i + len(nombre) + 1:].split("|")[0]

    def _extrae_id_atleta(self, html: str) -> None:
        if self.id_atleta:
            return
        m = (re.search(r"/static/atletas/[^/]+/[^/]+/[^/]+/([a-f0-9\-]{32,36})\.jpg", html, re.I)
             or re.search(r"idu=([a-f0-9\-]{32,36})", html, re.I))
        if not m:
            try:
                r = self.session.get(f"{self.box_url}/user/preferences.aspx", timeout=self.timeout)
                m = (re.search(r"/static/atletas/[^/]+/[^/]+/[^/]+/([a-f0-9\-]{32,36})\.jpg", r.text, re.I)
                     or re.search(r"idu=([a-f0-9\-]{32,36})", r.text, re.I))
            except requests.RequestException:
                m = None
        if m:
            self.id_atleta = m.group(1)

    # ---------------------------------------------------------------- llamadas
    def _get_json(self, ruta: str, reintentar_login: bool = True) -> dict:
        url = f"{self.box_url}/athlete/handlers/{ruta}"
        r = self.session.get(url, allow_redirects=False, timeout=self.timeout)
        if r.status_code in (301, 302) and "login" in r.headers.get("Location", "").lower():
            if not reintentar_login:
                raise SesionCaducada("La sesión de WodBuster ha caducado")
            self.login()
            return self._get_json(ruta, reintentar_login=False)
        if r.status_code != 200:
            raise WodBusterError(f"{ruta.split('?')[0]}: HTTP {r.status_code}")
        try:
            return r.json()
        except ValueError as e:
            raise WodBusterError(f"{ruta.split('?')[0]}: respuesta no JSON (¿Cloudflare?)") from e

    def dia(self, fecha: dt.date) -> Dia:
        return parse_dia(fecha, self.dia_raw(fecha))

    def dia_raw(self, fecha: dt.date) -> dict:
        return self._get_json(f"LoadClass.ashx?ticks={ticks(fecha)}")

    def _accion(self, handler: str, clase: Clase, con_idu: bool = False) -> Resultado:
        ruta = f"{handler}?id={clase.id}&ticks={ticks(clase.fecha)}"
        if con_idu and self.id_atleta:
            ruta += f"&idu={self.id_atleta.replace('-', '')}"
        ruta += f"&_={int(time.time() * 1000)}"
        data = self._get_json(ruta)
        res = data.get("Res") or {}
        return Resultado(bool(res.get("EsCorrecto")), res.get("ErrorMsg") or "", data)

    def reservar(self, clase: Clase, mover: bool = False) -> Resultado:
        return self._accion("Calendario_Mover.ashx" if mover else "Calendario_Inscribir.ashx", clase)

    def cancelar(self, clase: Clase) -> Resultado:
        return self._accion("Calendario_Borrar.ashx", clase, con_idu=True)

    def lista_espera(self, clase: Clase) -> Resultado:
        """Apuntarse a la lista de espera / aviso de plaza libre (botón 'Avisar' de la web).

        EXPERIMENTAL: no está documentado; si tu box usa otro botón, ejecuta
        `python -m wodbot diagnostico` y revisa el JSON.
        """
        return self._accion("Calendario_Avisar.ashx", clase)
