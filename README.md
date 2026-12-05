# WodBot · reservas automáticas en WodBuster

Bot en Python que:

- **Reserva al segundo exacto** en que abren las reservas. Se prepara 90 s antes (sesión iniciada y conexión abierta), ajusta la hora con el reloj de WodBuster y empieza a preguntar unos milisegundos antes de la apertura.
- **Vigila las clases llenas** cada ~12 s y reserva en cuanto alguien cancela.
- **Se apunta a la lista de espera** cuando una clase está llena.
- **Cancela a tiempo** las clases de los días que marques como ausencia y te **recuerda** que puedes cancelar antes de que acabe el plazo.
- **Te avisa por email** (Gmail) de cada reserva, plaza conseguida, lista de espera, cancelación o error.

> ⚠️ WodBuster no tiene API pública. El bot imita lo que hace su web, así que puede dejar de funcionar si cambian algo. Revisa las condiciones de uso de WodBuster y de tu box sobre automatización.

---

## 1. Configuración (común a todas las opciones)

1. Copia `config.example.yaml` como `config.yaml` y rellena:
   - `box_url`: la dirección de tu box (`https://tubox.wodbuster.com`).
   - `clases`: día, hora y, si quieres, el tipo de cada clase.
   - `reservas.dias_antelacion` y `reservas.hora_apertura`: cuándo abren las reservas.
   - `cancelacion.horas_antes_limite`: hasta cuándo se puede cancelar.
   - `vigilar: true/false` en cada clase.
   - `avisos.email_destino`: dónde quieres recibir los avisos.
2. Copia `.env.example` como `.env` y pon tu usuario y contraseña de WodBuster y la **contraseña de aplicación** de Gmail. Se crea en https://myaccount.google.com/apppasswords y necesita la verificación en dos pasos activada.

`config.yaml` y `.env` están en `.gitignore`: **nunca se suben a GitHub**. Es importante porque este repositorio es público.

### Ausencias (cancelar a tiempo)

Añade en `config.yaml` los días o las clases a las que no vas a ir:

```yaml
ausencias:
  - "2026-12-24"          # todo el día
  - "2026-12-28 19:00"    # solo esa clase
```

El bot no las reserva y, si ya estaban reservadas, las cancela enseguida. Si el plazo ya pasó, te avisa. En el modo 24/7, `config.yaml` se recarga solo al guardarlo.

Si cancelas una clase a mano desde la app de WodBuster, el bot lo detecta y no la vuelve a reservar.

---

## 2. Comandos

```bash
python -m wodbot probar                   # comprueba login, horario y email
```
```bash
python -m wodbot plan                     # tus clases y cuándo abren
```
```bash
python -m wodbot horario mañana           # horario de un día (plazas, estado)
```
```bash
python -m wodbot reservar 2026-12-14 19:00 --tipo WOD   # reservar ya
```
```bash
python -m wodbot reservar 2026-12-21 19:00 --esperar    # esperar a la apertura y reservar al segundo
```
```bash
python -m wodbot cancelar 2026-12-14 19:00
```
```bash
python -m wodbot diagnostico mañana       # guarda la respuesta cruda de WodBuster (para depurar)
```
```bash
python -m wodbot ejecutar                 # modo 24/7: hace todo
```

Los registros se guardan en `datos/wodbot.log`.

**Primera prueba recomendada:** reserva una clase poco concurrida con `reservar` y cancélala con `cancelar` antes de confiar en el modo automático.

---

## 3. Dónde ejecutarlo

### Opción A · Oracle Cloud Always Free (recomendada)

1. Crea una cuenta en https://www.oracle.com/cloud/free/. Elige la región **Madrid** y usa una tarjeta física, no virtual ni prepago. No se cobra nada salvo que mejores la cuenta.
2. Crea una instancia: *Compute → Instances → Create*. Elige **Ubuntu 22.04 o 24.04** y la forma `VM.Standard.A1.Flex` (ARM, 1 OCPU y 6 GB bastan). Si no hay capacidad ARM, usa `VM.Standard.E2.1.Micro` (AMD). Descarga la clave SSH.
3. Conéctate y clona el repositorio:
   ```bash
   ssh -i tu_clave ubuntu@IP_DE_LA_MAQUINA
   ```
   ```bash
   git clone https://github.com/pmora-05/wodbotbuster.git && cd wodbotbuster
   ```
4. Instala el bot. Esto instala Python, sincroniza el reloj con chrony y crea el servicio:
   ```bash
   bash deploy/instalar_linux.sh
   ```
5. Edita `config.yaml` y `.env` (con `nano config.yaml` y `nano .env`) y comprueba que todo va bien:
   ```bash
   .venv/bin/python -m wodbot probar
   ```
6. Arranca el bot y mira lo que hace:
   ```bash
   sudo systemctl start wodbot
   ```
   ```bash
   journalctl -u wodbot -f
   ```

Oracle puede reclamar las instancias Always Free que considere inactivas. Entra en la consola de vez en cuando.

### Opción B · Raspberry Pi u otro Linux en casa

Sigue los mismos pasos 3 a 6 de Oracle.

### Opción C · Mac (launchd)

```bash
cd wodbotbuster && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
```
```bash
cp config.example.yaml config.yaml && cp .env.example .env   # y edítalos
```
```bash
.venv/bin/python -m wodbot probar
```
```bash
mkdir -p datos && sed "s#RUTA#$(pwd)#g" deploy/com.wodbot.plist > ~/Library/LaunchAgents/com.wodbot.plist
```
```bash
launchctl load ~/Library/LaunchAgents/com.wodbot.plist
```

Solo funciona mientras el Mac esté encendido, sin dormir y con internet. Puedes evitar que se duerma en *Ajustes → Batería / Pantalla*.

### Opción D · GitHub Actions (sin servidor, menos preciso)

1. En GitHub ve a **Settings → Secrets and variables → Actions** y crea estos secretos:
   `WODBUSTER_USUARIO`, `WODBUSTER_PASSWORD`, `GMAIL_USUARIO`, `GMAIL_APP_PASSWORD` y `WODBOT_CONFIG`, este último con **todo el contenido** de tu `config.yaml`.
2. Prueba con **Actions → WodBot → Run workflow**.
3. Activa el horario: en `.github/workflows/wodbot.yml`, quita el `#` de las líneas `schedule` y `cron` y ajusta la hora. El cron va en UTC y GitHub lo retrasa a menudo, así que el trabajo arranca horas antes y el bot espera dentro hasta el segundo exacto.

Ten en cuenta:
- GitHub desactiva los flujos programados tras unos 60 días sin actividad en el repositorio.
- Cada ejecución dura como máximo unas 6 horas, así que no vigila las 24 h.
- En un repositorio público los **registros de Actions son públicos**. Las contraseñas aparecen ocultas, pero se ven las horas de tus clases. Si te importa, haz el repositorio privado (2000 minutos gratis al mes) o usa Oracle.

---

## 4. Cómo funciona por dentro

| Acción | Llamada a WodBuster |
|---|---|
| Login | `wodbuster.com/account/login.aspx` (formulario ASP.NET + “confiar en este dispositivo”) |
| Horario de un día | `/athlete/handlers/LoadClass.ashx?ticks=<medianoche UTC>` |
| Reservar | `/athlete/handlers/Calendario_Inscribir.ashx?id=…&ticks=…` |
| Cambiar reserva del día | `/athlete/handlers/Calendario_Mover.ashx` (solo con `permitir_cambio: true`) |
| Cancelar | `/athlete/handlers/Calendario_Borrar.ashx?id=…&ticks=…&idu=…` |
| Lista de espera / aviso | `/athlete/handlers/Calendario_Avisar.ashx` (**experimental**) |

La sesión se guarda en `datos/cookies.json` para no tener que iniciar sesión cada vez.

**Si algo no cuadra con tu box** (por ejemplo, la lista de espera), ejecuta `python -m wodbot diagnostico <fecha>` con una clase llena. Guarda en `datos/` la respuesta de WodBuster, sin contraseñas, para poder ajustar el bot.

**Cloudflare:** WodBuster usa Cloudflare, que a veces bloquea las IPs de centros de datos (Oracle, GitHub). Si `probar` dice que no recibe el formulario de login, prueba desde casa o el Mac.

## 5. Tests

```bash
pip install pytest && python -m pytest -q
```

Los tests usan un WodBuster falso y un reloj simulado. Comprueban, entre otras cosas, que la reserva sale menos de 200 ms después de la apertura.
