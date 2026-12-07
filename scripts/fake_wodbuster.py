#!/usr/bin/env python3
"""WodBuster y servidor de correo FALSOS para probar WodBot en local (npm run dev).

Uso:  python3 scripts/fake_wodbuster.py   (WodBuster en :8790, SMTP en :2525)
Control: POST http://127.0.0.1:8790/control  {"abre": <epoch ms>, "llena": "20:00"}
Estado:  GET  http://127.0.0.1:8790/control
"""
import datetime as dt
import json
import socketserver
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Europe/Madrid")
ESTADO = {
    "abre": 0,            # epoch ms a partir del cual se publican los días >= mañana
    "reservas": {},       # "ticks:id" -> True
    "esperas": [],
    "llamadas": [],       # (ms, ruta)
    "emails": [],
    "plazas_libres_20": 0,
}
ATLETA = "0123456789abcdef0123456789abcdef"


def clases_del_dia(tk: int):
    fecha = dt.datetime.fromtimestamp(tk, dt.timezone.utc).date()
    hoy = dt.datetime.now(TZ).date()
    publicado = fecha <= hoy or time.time() * 1000 >= ESTADO["abre"]
    if not publicado:
        return {"Data": [], "SegundosHastaPublicacion": max(0, (ESTADO["abre"] - time.time() * 1000) / 1000),
                "PrimeraHoraPublicacion": "12/31/2026 12:00:00"}
    data = []
    for hora, nombre, cid, plazas, ocupadas in (("07:00:00", "WOD", 1, 12, 4), ("19:00:00", "WOD", 2, 12, 5),
                                                ("20:00:00", "Open", 3, 10, 10 - ESTADO["plazas_libres_20"])):
        cid = tk // 86400 * 10 + cid
        mia = ESTADO["reservas"].get(f"{tk}:{cid}")
        total = ocupadas + (1 if mia else 0)
        espera = cid in ESTADO["esperas"]
        # Estados reales: Borrable (tuya), Inscribible (hay plaza), Avisable (llena), "" + BorrableAviso (en espera)
        estado = "Borrable" if mia else ("" if espera else ("Inscribible" if total < plazas else "Avisable"))
        data.append({"Hora": hora, "Valores": [{"TipoEstado": estado, "BorrableAviso": espera and not mia, "Valor": {
            "Id": cid, "Nombre": nombre, "Plazas": plazas, "AtletasEntrenando": [{}] * total,
            "AtletasEnListaDeEspera": 1 if espera else 0}}]})
    return {"Data": data}


class WB(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def envia(self, code, body="", headers=None, ctype="text/html"):
        b = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def logueado(self):
        return "sid=ok" in (self.headers.get("Cookie") or "")

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        ESTADO["llamadas"].append((time.time() * 1000, u.path))
        if u.path == "/control":
            e = {k: v for k, v in ESTADO.items() if k != "llamadas"}
            e["llamadas"] = ESTADO["llamadas"][-40:]
            return self.envia(200, json.dumps(e), ctype="application/json")
        if u.path == "/account/login.aspx":
            # Copia de la estructura real (diciembre 2026): token anti-CSRF en campo + cookie
            return self.envia(200, PAGINA_LOGIN, headers={"Set-Cookie": "__RequestVerificationToken=tok-cookie; Path=/; HttpOnly"})
        if not self.logueado():
            return self.envia(302, headers={"Location": "/account/login.aspx"})
        if u.path == "/account/roadtobox.aspx":
            return self.envia(302, headers={"Location": f"http://127.0.0.1:{self.server.server_address[1]}/box/user/"})
        if u.path in ("/box/user/", "/user/"):
            return self.envia(200, f'<img src="/static/atletas/a/b/c/{ATLETA}.jpg">')
        h = u.path.rsplit("/", 1)[-1]
        if h == "LoadClass.ashx":
            return self.envia(200, json.dumps(clases_del_dia(int(q["ticks"][0]))), ctype="application/json")
        if h in ("Calendario_Inscribir.ashx", "Calendario_Borrar.ashx", "Calendario_Avisar.ashx"):
            tk, cid = int(q["ticks"][0]), int(q["id"][0])
            ok, msg = True, ""
            if h == "Calendario_Inscribir.ashx":
                if time.time() * 1000 < ESTADO["abre"] and dt.datetime.fromtimestamp(tk, dt.timezone.utc).date() > dt.datetime.now(TZ).date():
                    ok, msg = False, "La reserva todavía no está disponible"
                elif cid % 10 == 3 and ESTADO["plazas_libres_20"] <= 0:
                    ok, msg = False, "La clase está completa"
                elif ESTADO.get("inscribir_falso"):
                    ESTADO["inscribir_falso"] = False  # responde OK pero no reserva (una vez)
                else:
                    ESTADO["reservas"][f"{tk}:{cid}"] = True
                    if cid % 10 == 3:
                        ESTADO["plazas_libres_20"] -= 1
            elif h == "Calendario_Borrar.ashx":
                ok = q.get("idu") == [ATLETA] and ESTADO["reservas"].pop(f"{tk}:{cid}", None) is not None
            else:
                # Como el real: devuelve el horario del día, sin "Res"
                if cid not in ESTADO["esperas"]:
                    ESTADO["esperas"].append(cid)
                return self.envia(200, json.dumps(clases_del_dia(tk)), ctype="application/json")
            if ok and h == "Calendario_Inscribir.ashx" and cid in ESTADO["esperas"]:
                ESTADO["esperas"].remove(cid)
            return self.envia(200, json.dumps({"Res": {"EsCorrecto": ok, "ErrorMsg": msg}}), ctype="application/json")
        self.envia(404)

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        raw = self.rfile.read(n).decode()
        if self.path == "/control":
            ESTADO.update(json.loads(raw))
            return self.envia(200, "{}", ctype="application/json")
        b = {k: v[0] for k, v in parse_qs(raw, keep_blank_values=True).items()}
        delta = lambda *bloques: "1|#||4|" + "".join(f"{len(c)}|{t}|{i}|{c}|" for t, i, c in bloques)
        token_ok = b.get("__RequestVerificationToken") == "tok-campo" and "__RequestVerificationToken=tok-cookie" in (self.headers.get("Cookie") or "")
        if not token_ok or "__VIEWSTATEC" not in b or b.get("ctl00$ctl00$body$CtlIdiomaAcceso$IoIdioma") != "es":
            return self.envia(500, "<h1>Error de servidor</h1>")
        sm = b.get("ctl00$ctl00$body$ctl00", "")
        if sm.endswith("CtlLogin$CtlAceptar"):
            if b.get("ctl00$ctl00$body$body$CtlLogin$IoPassword") != "bien":
                return self.envia(200, delta(("updatePanel", "body_body_CtlUp", '<div class="Warning">Usuario o contraseña incorrectos</div>'),
                                             ("hiddenField", "__EVENTVALIDATION", "ev-err")), ctype="text/plain")
            # Igual que el real: pregunta «recordar» y un script pulsa solo el botón oculto CtlLoginComplete
            return self.envia(200, delta(("updatePanel", "body_body_CtlUp", PANEL_RECORDAR),
                                         ("hiddenField", "__VIEWSTATEC", "vs2"), ("hiddenField", "__EVENTVALIDATION", "ev2"),
                                         ("asyncPostBackControlIDs", "", "ctl00$ctl00$body$CtlIdiomaAcceso$IoIdioma,body_CtlIdiomaAcceso_IoIdioma"),
                                         ("updatePanelIDs", "", "fctl00$ctl00$body$CtlIdiomaUp,body_CtlIdiomaUp,fctl00$ctl00$body$body$CtlUp,body_body_CtlUp"),
                                         ("scriptBlock", "ScriptContentNoTags", "$('#body_body_CtlLoginComplete').click();")), ctype="text/plain")
        # Paso 2 real: formulario normal (no AJAX) con el botón oculto y sin los campos del login
        if (not sm and "ctl00$ctl00$body$body$CtlLoginComplete" in b and b.get("__VIEWSTATEC") == "vs2"
                and not any("CtlLogin$" in k for k in b) and "__ASYNCPOST" not in b):
            return self.envia(302, headers={"Location": "/user/", "Set-Cookie": "sid=ok; Path=/"})
        if sm or "__ASYNCPOST" in b:
            return self.envia(400, '{"subject":"No hemos podido atender tu solicitud","body":"Por favor inténtalo"}', ctype="application/json")
        return self.envia(500, "<h1>Petición inesperada</h1>")


PAGINA_LOGIN = """<!DOCTYPE html><html><head><title>Iniciar sesión - WodBuster</title></head><body>
<form method="post" action="./login.aspx" id="form">
<input type="hidden" name="__RequestVerificationToken" id="__RequestVerificationToken" value="tok-campo" />
<input type="hidden" name="__EVENTTARGET" id="__EVENTTARGET" value="" />
<input type="hidden" name="__EVENTARGUMENT" id="__EVENTARGUMENT" value="" />
<input type="hidden" name="__LASTFOCUS" id="__LASTFOCUS" value="" />
<input type="hidden" name="__VIEWSTATEC" id="__VIEWSTATEC" value="vs" />
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="" />
<input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="ev" />
<script type="text/javascript">Sys.WebForms.PageRequestManager._initialize('ctl00$ctl00$body$ctl00', 'form', ['fctl00$ctl00$body$CtlIdiomaUp','body_CtlIdiomaUp','fctl00$ctl00$body$body$CtlUp','body_body_CtlUp'], ['ctl00$ctl00$body$CtlIdiomaAcceso$IoIdioma','body_CtlIdiomaAcceso_IoIdioma'], [], 90, 'ctl00$ctl00');</script>
<button type="button">ES</button><button type="button">EN</button>
<div id="body_CtlIdiomaUp"><select name="ctl00$ctl00$body$CtlIdiomaAcceso$IoIdioma" id="body_CtlIdiomaAcceso_IoIdioma"><option selected="selected" value="es">Español</option><option value="en">English</option></select></div>
<input type="submit" name="ctl00$ctl00$body$body$CtlLoginComplete" value="" id="body_body_CtlLoginComplete" style="display:none" />
<div id="body_body_CtlUp">
<input type="hidden" name="ctl00$ctl00$body$body$CtlLogin$IoTri" id="body_body_CtlLogin_IoTri" />
<input type="hidden" name="ctl00$ctl00$body$body$CtlLogin$IoTrg" id="body_body_CtlLogin_IoTrg" />
<input type="hidden" name="ctl00$ctl00$body$body$CtlLogin$IoTra" id="body_body_CtlLogin_IoTra" />
<input name="ctl00$ctl00$body$body$CtlLogin$IoEmail" type="email" id="body_body_CtlLogin_IoEmail" />
<input name="ctl00$ctl00$body$body$CtlLogin$IoPassword" type="password" id="body_body_CtlLogin_IoPassword" />
<input type="submit" name="ctl00$ctl00$body$body$CtlLogin$CtlAceptar" value="Aceptar" id="body_body_CtlLogin_CtlAceptar" />
<button type="button" id="googleReg">Google</button>
<input type="hidden" name="ctl00$ctl00$body$body$CtlLogin$cIoUid" id="cIoUid" />
<input type="submit" name="ctl00$ctl00$body$body$CtlLogin$cCtlFireBaseAceptar" value="" id="cCtlFireBaseAceptar" />
</div>
</form></body></html>"""

PANEL_RECORDAR = """<h3>¿Quieres recordar este dispositivo?</h3>
<label class="button"><input id="body_body_CtlConfiar_CtlSeguro" type="radio" name="ctl00$ctl00$body$body$CtlConfiar$dispositivo" value="CtlSeguro" onclick="javascript:setTimeout(&#39;__doPostBack(\\&#39;ctl00$ctl00$body$body$CtlConfiar$CtlSeguro\\&#39;,\\&#39;\\&#39;)&#39;, 0)" /><label for="body_body_CtlConfiar_CtlSeguro">Recordar este dispositivo</label></label>
<label class="button"><input id="body_body_CtlConfiar_CtlNoSeguro" type="radio" name="ctl00$ctl00$body$body$CtlConfiar$dispositivo" value="CtlNoSeguro" /><label for="body_body_CtlConfiar_CtlNoSeguro">No recordar</label></label>"""


class SMTP(socketserver.StreamRequestHandler):
    def handle(self):
        w = lambda s: self.wfile.write((s + "\r\n").encode())
        w("220 falso")
        datos, en_data = [], False
        for linea in self.rfile:
            l = linea.decode().rstrip("\r\n")
            if en_data:
                if l == ".":
                    en_data = False
                    ESTADO["emails"].append("\n".join(datos))
                    w("250 ok")
                else:
                    datos.append(l)
                continue
            cmd = l.split(" ")[0].upper()
            if cmd == "EHLO": w("250-falso"); w("250 AUTH PLAIN")
            elif cmd == "AUTH": w("235 ok")
            elif cmd in ("MAIL", "RCPT"): w("250 ok")
            elif cmd == "DATA": w("354 adelante"); en_data = True; datos = []
            elif cmd == "QUIT": w("221 adios"); return
            else: w("500 ?")


if __name__ == "__main__":
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    smtp = socketserver.ThreadingTCPServer(("127.0.0.1", 2525), SMTP)
    threading.Thread(target=smtp.serve_forever, daemon=True).start()
    print("WodBuster falso en http://127.0.0.1:8790 · SMTP falso en :2525", flush=True)
    ThreadingHTTPServer(("127.0.0.1", 8790), WB).serve_forever()
