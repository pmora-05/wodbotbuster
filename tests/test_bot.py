import datetime as dt
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

import pytest

from wodbot import bot as botmod
from wodbot import client as clientmod
from wodbot.bot import Bot, Objetivo, apertura, objetivos
from wodbot.client import Resultado, WodBusterClient, parse_dia, ticks
from wodbot.config import carga_config
from wodbot.state import Estado

TZ = ZoneInfo("Europe/Madrid")


def escribe_config(tmp_path: Path, extra: str = "") -> Path:
    ruta = tmp_path / "config.yaml"
    ruta.write_text(f"""
box_url: https://prueba.wodbuster.com
clases:
  - dia: lunes
    hora: "19:00"
    tipo: wod
  - dia: miércoles
    hora: "07:30"
    vigilar: false
reservas:
  dias_antelacion: 7
  hora_apertura: "12:00:00"
  reintentar_durante_segundos: 30
cancelacion:
  horas_antes_limite: 2
  recordatorio_horas_antes: 3
vigilancia:
  intervalo_segundos: 10
ausencias:
  - "2026-12-16"
{extra}
directorio_datos: {tmp_path / 'datos'}
""")
    return ruta


@pytest.fixture
def cfg(tmp_path, monkeypatch):
    monkeypatch.setenv("WODBUSTER_USUARIO", "u")
    monkeypatch.setenv("WODBUSTER_PASSWORD", "p")
    return carga_config(escribe_config(tmp_path))


def dia_json(clases, publicado=True, segundos=None):
    """clases: lista de (hora, nombre, id, plazas, ocupadas, estado)."""
    data = []
    for hora, nombre, id_, plazas, ocupadas, estado in clases:
        data.append({"Hora": hora, "Valores": [{"TipoEstado": estado, "Valor": {
            "Id": id_, "Nombre": nombre, "Plazas": plazas,
            "AtletasEntrenando": [{"Url": "x"}] * ocupadas}}]})
    r = {"Data": data if publicado else []}
    if segundos is not None:
        r["SegundosHastaPublicacion"] = segundos
    return r


# ------------------------------------------------------------------ config
def test_config_y_calendario(cfg):
    assert cfg.clases[0].dia_semana == 0 and cfg.clases[1].dia_semana == 2
    assert cfg.clases[1].vigilar is False
    lunes = dt.date(2026, 12, 14)
    objs = objetivos(cfg, lunes, lunes + dt.timedelta(days=6))
    assert [o.clave for o in objs] == ["2026-12-14 19:00", "2026-12-16 07:30"]
    ap = apertura(cfg, objs[0])
    assert ap == dt.datetime(2026, 12, 7, 12, 0, tzinfo=TZ)
    assert cfg.esta_ausente(dt.date(2026, 12, 16), dt.time(7, 30))


def test_apertura_misma_hora_que_clase(tmp_path, monkeypatch):
    ruta = escribe_config(tmp_path)
    ruta.write_text(ruta.read_text().replace('hora_apertura: "12:00:00"', "hora_apertura: clase"))
    c = carga_config(ruta, requiere_credenciales=False)
    o = Objetivo(dt.date(2026, 12, 14), c.clases[0], TZ)
    assert apertura(c, o) == dt.datetime(2026, 12, 7, 19, 0, tzinfo=TZ)


def test_ticks_y_parseo():
    assert ticks(dt.date(2026, 1, 1)) == 1767225600
    d = parse_dia(dt.date(2026, 1, 1), dia_json([("19:00:00", "WOD", 5, 10, 10, "Inscribible"),
                                                 ("20:00:00", "Open", 6, 10, 3, "Borrable")]))
    assert d.publicado and d.clases[0].llena and not d.clases[1].llena
    assert d.clases[1].reservada and d.clases[1].libres == 7


# ------------------------------------------------------------- fake client
class FakeClient:
    def __init__(self):
        self.dias = {}           # fecha -> dict json (o callable)
        self.reservas = []
        self.cancelaciones = []
        self.esperas = []
        self.respuesta_reserva = Resultado(True)
        self.id_atleta = "abc"

    def asegura_sesion(self):
        pass

    def dia(self, fecha):
        d = self.dias.get(fecha, {"Data": []})
        return parse_dia(fecha, d() if callable(d) else d)

    def reservar(self, clase, mover=False):
        self.reservas.append((clase.id, mover))
        return self.respuesta_reserva

    def cancelar(self, clase):
        self.cancelaciones.append(clase.id)
        return Resultado(True)

    def lista_espera(self, clase):
        self.esperas.append(clase.id)
        return Resultado(True)


class FakeNotif:
    def __init__(self):
        self.enviados = []

    def enviar(self, evento, asunto, cuerpo):
        self.enviados.append((evento, asunto))
        return True


class Reloj:
    def __init__(self, t):
        self.t = t

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.t += s


@pytest.fixture
def entorno(cfg, tmp_path, monkeypatch):
    reloj = Reloj(dt.datetime(2026, 12, 7, 11, 58, 40, tzinfo=TZ).timestamp())
    monkeypatch.setattr(botmod.time, "sleep", reloj.sleep)
    fc, fn = FakeClient(), FakeNotif()
    b = Bot(cfg, fc, fn, Estado(tmp_path / "estado.json"), reloj=reloj)
    return b, fc, fn, reloj


# ------------------------------------------------------- reserva programada
def test_reserva_en_el_segundo_de_apertura(entorno):
    b, fc, fn, reloj = entorno
    fecha = dt.date(2026, 12, 14)
    apertura_ts = dt.datetime(2026, 12, 7, 12, 0, tzinfo=TZ).timestamp()
    momento_reserva = []

    def horario():
        if reloj() < apertura_ts:
            return dia_json([], publicado=False, segundos=apertura_ts - reloj())
        return dia_json([("19:00:00", "WOD", 77, 12, 3, "Inscribible"),
                         ("19:00:00", "Halterofilia", 78, 8, 0, "Inscribible")])

    fc.dias[fecha] = horario
    orig = fc.reservar
    fc.reservar = lambda c, mover=False: (momento_reserva.append(reloj()), orig(c, mover))[1]

    aperturas = b.proximas_aperturas(b.ahora(), horas=1)
    assert len(aperturas) == 1 and aperturas[0][0].timestamp() == apertura_ts
    res = b.reservar_en_apertura(*aperturas[0])

    assert res == {"2026-12-14 19:00": "ok"}
    assert fc.reservas == [(77, False)]           # la de tipo WOD, no Halterofilia
    assert 0 <= momento_reserva[0] - apertura_ts < 0.2  # reservada en menos de 200 ms
    assert fn.enviados[0][0] == "reserva"
    assert b.proximas_aperturas(b.ahora(), horas=1) == []  # no repite


def test_apertura_clase_llena_va_a_lista_de_espera(entorno):
    b, fc, fn, reloj = entorno
    fecha = dt.date(2026, 12, 14)
    fc.dias[fecha] = dia_json([("19:00:00", "WOD", 77, 12, 12, "Inscribible")])
    res = b.reservar_en_apertura(*b.proximas_aperturas(b.ahora(), horas=1)[0])
    assert res["2026-12-14 19:00"] == "lleno"
    assert fc.esperas == [77] and fc.reservas == []
    assert fn.enviados[-1][0] == "lista_espera"


def test_reintenta_si_wodbuster_dice_que_aun_no(entorno):
    b, fc, fn, reloj = entorno
    fecha = dt.date(2026, 12, 14)
    fc.dias[fecha] = dia_json([("19:00:00", "WOD", 77, 12, 0, "Inscribible")])
    respuestas = [Resultado(False, "La reserva todavía no está disponible"), Resultado(True)]
    fc.reservar = lambda c, mover=False: (fc.reservas.append(c.id), respuestas.pop(0))[1]
    res = b.reservar_en_apertura(*b.proximas_aperturas(b.ahora(), horas=1)[0])
    assert res["2026-12-14 19:00"] == "ok" and fc.reservas == [77, 77]


def test_no_mueve_otra_reserva_sin_permiso(entorno):
    b, fc, fn, reloj = entorno
    fc.dias[dt.date(2026, 12, 14)] = dia_json([("19:00:00", "WOD", 77, 12, 0, "Cambiable")])
    res = b.reservar_en_apertura(*b.proximas_aperturas(b.ahora(), horas=1)[0])
    assert res["2026-12-14 19:00"] == "cambio" and fc.reservas == []


# ------------------------------------------------------------- vigilancia
def test_vigilancia_coge_plaza_y_respeta_cancelacion_manual(entorno):
    b, fc, fn, reloj = entorno
    reloj.t = dt.datetime(2026, 12, 14, 10, 0, tzinfo=TZ).timestamp()  # lunes, clase a las 19
    fecha = dt.date(2026, 12, 14)
    fc.dias[fecha] = dia_json([("19:00:00", "WOD", 77, 12, 12, "Inscribible")])
    b.vigilar()
    b.vigilar()
    assert fc.esperas == [77] and fc.reservas == []   # lista de espera solo una vez

    fc.dias[fecha] = dia_json([("19:00:00", "WOD", 77, 12, 11, "Inscribible")])
    b.vigilar()
    assert fc.reservas == [(77, False)]
    assert ("plaza" in [e for e, _ in fn.enviados])

    fc.dias[fecha] = dia_json([("19:00:00", "WOD", 77, 12, 11, "Borrable")])
    b.vigilar()
    # el usuario cancela a mano en WodBuster -> no la volvemos a coger
    fc.dias[fecha] = dia_json([("19:00:00", "WOD", 77, 12, 5, "Inscribible")])
    b.vigilar()
    b.vigilar()
    assert fc.reservas == [(77, False)]


# ----------------------------------------------- cancelaciones y recordatorios
def test_cancela_ausencias_a_tiempo_y_recuerda(entorno):
    b, fc, fn, reloj = entorno
    reloj.t = dt.datetime(2026, 12, 14, 14, 30, tzinfo=TZ).timestamp()
    fc.dias[dt.date(2026, 12, 16)] = dia_json([("07:30:00", "WOD", 90, 10, 4, "Borrable")])
    fc.dias[dt.date(2026, 12, 14)] = dia_json([("19:00:00", "WOD", 77, 10, 4, "Borrable")])
    b.gestionar_cancelaciones()
    b.gestionar_cancelaciones()
    assert fc.cancelaciones == [90]
    eventos = [e for e, _ in fn.enviados]
    assert eventos.count("recordatorio") == 1  # 14:30 está dentro de [14:00, 17:00)
    assert eventos.count("cancelacion") == 1


def test_avisa_si_es_tarde_para_cancelar(entorno):
    b, fc, fn, reloj = entorno
    reloj.t = dt.datetime(2026, 12, 16, 6, 0, tzinfo=TZ).timestamp()
    fc.dias[dt.date(2026, 12, 16)] = dia_json([("07:30:00", "WOD", 90, 10, 4, "Borrable")])
    b.gestionar_cancelaciones()
    assert fc.cancelaciones == [] and "Ya es tarde" in fn.enviados[0][1]


# ------------------------------------------------ cliente HTTP contra un WodBuster falso
class FakeWodBuster(BaseHTTPRequestHandler):
    sesiones = set()
    llamadas = []

    def log_message(self, *a):
        pass

    def _envia(self, codigo, cuerpo="", cabeceras=None, tipo="text/html"):
        self.send_response(codigo)
        self.send_header("Content-Type", tipo)
        for k, v in (cabeceras or {}).items():
            self.send_header(k, v)
        datos = cuerpo.encode()
        self.send_header("Content-Length", str(len(datos)))
        self.end_headers()
        self.wfile.write(datos)

    def _logueado(self):
        return "sid=ok" in (self.headers.get("Cookie") or "")

    def do_GET(self):
        u = urlparse(self.path)
        FakeWodBuster.llamadas.append(u.path)
        if u.path == "/account/login.aspx":
            return self._envia(200, '<input id="__VIEWSTATEC" value="vs"/><input id="__EVENTVALIDATION" value="ev"/>'
                                    '<input id="CSRFToken" value="tok"/>')
        if not self._logueado():
            return self._envia(302, cabeceras={"Location": "/account/login.aspx"})
        if u.path == "/user/":
            return self._envia(200, '<img src="/static/atletas/a/b/c/0123456789abcdef0123456789abcdef.jpg">')
        q = parse_qs(u.query)
        if u.path.endswith("LoadClass.ashx"):
            return self._envia(200, json.dumps(dia_json([("19:00:00", "WOD", 5, 10, 2, "Inscribible")])),
                               tipo="application/json")
        if u.path.endswith("Calendario_Inscribir.ashx"):
            ok = q["id"] == ["5"]
            return self._envia(200, json.dumps({"Res": {"EsCorrecto": ok, "ErrorMsg": "" if ok else "no"}}),
                               tipo="application/json")
        if u.path.endswith("Calendario_Borrar.ashx"):
            ok = q.get("idu") == ["0123456789abcdef0123456789abcdef"]
            return self._envia(200, json.dumps({"Res": {"EsCorrecto": ok}}), tipo="application/json")
        self._envia(404)

    def do_POST(self):
        largo = int(self.headers.get("Content-Length", 0))
        cuerpo = parse_qs(self.rfile.read(largo).decode())
        if cuerpo.get("ctl00$ctl00$body$body$CtlLogin$IoPassword") == ["bien"]:
            return self._envia(200, "1|#||4|__VIEWSTATEC|vs2|__EVENTVALIDATION|ev2|",
                               cabeceras={"Set-Cookie": "sid=ok; Path=/"})
        if cuerpo.get("ctl00$ctl00$body$body$CtlLogin$IoPassword"):
            return self._envia(200, '<span class="Warning">mal</span>')
        return self._envia(200, "ok")


@pytest.fixture
def servidor(monkeypatch):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeWodBuster)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    monkeypatch.setattr(clientmod, "LOGIN_URL", base + "/account/login.aspx")
    monkeypatch.setattr(clientmod, "ROAD_TO_BOX_URL", base + "/account/roadtobox.aspx")
    yield base
    srv.shutdown()


def test_cliente_http_login_reserva_y_cancela(servidor, tmp_path):
    c = WodBusterClient(servidor, "yo@x.com", "bien", ruta_cookies=tmp_path / "cookies.json")
    c.asegura_sesion()
    assert c.id_atleta == "0123456789abcdef0123456789abcdef"
    dia = c.dia(dt.date(2026, 12, 14))
    assert dia.clases[0].id == 5 and dia.clases[0].libres == 8
    assert c.reservar(dia.clases[0]).ok
    assert c.cancelar(dia.clases[0]).ok
    # La sesión se reutiliza desde las cookies guardadas, sin volver a hacer login
    c2 = WodBusterClient(servidor, "yo@x.com", "bien", ruta_cookies=tmp_path / "cookies.json")
    FakeWodBuster.llamadas.clear()
    c2.asegura_sesion()
    assert "/account/login.aspx" not in FakeWodBuster.llamadas


def test_cliente_http_password_incorrecta(servidor):
    c = WodBusterClient(servidor, "yo@x.com", "mal")
    with pytest.raises(clientmod.LoginError):
        c.login()
