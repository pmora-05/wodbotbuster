# WodBot · reservas automáticas en WodBuster

WodBot reserva tus clases de WodBuster por ti y se maneja desde el móvil.

- ⚡ **Reserva en el segundo exacto** en que abren las reservas.
- 👀 **Vigila las clases llenas** y reserva en cuanto alguien cancela.
- ⏳ **Se apunta a la lista de espera** si la clase está llena.
- 🗓️ **Cancela a tiempo** los días que marques como «No voy» y te recuerda el plazo de cancelación.
- ✉️ **Te avisa por email** de todo lo que hace.
- 📱 **Se usa desde el iPhone** (o Android) como una app: se instala desde Safari, sin App Store.
- 💸 **Es gratis y no pide tarjeta.** Funciona en el plan gratuito de Cloudflare.

Cada persona instala **su propia copia**, así que nadie más ve tus contraseñas.

> WodBot no es una app oficial de WodBuster. WodBuster no tiene API pública: el bot imita lo que hace su web y puede dejar de funcionar si la cambian. Revisa las normas de tu box sobre automatización.

---

## Instalar tu WodBot (unos 10 minutos)

Necesitas una **cuenta de GitHub** y una **cuenta de Cloudflare**. Las dos son gratuitas y **no piden tarjeta**.

1. Pulsa este botón:

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/pmora-05/wodbotbuster)

2. Inicia sesión o crea tu cuenta de Cloudflare y conecta tu GitHub cuando te lo pida. Cloudflare crea una copia del proyecto en tu GitHub.
3. En la pantalla de configuración, rellena **`APP_PASSWORD`**: es la contraseña con la que entrarás en tu app. Elige una larga.
4. Pulsa **Create and deploy** y espera 1 o 2 minutos.
5. Abre la dirección que te da Cloudflare, del estilo `https://wodbot.tu-usuario.workers.dev`.
6. **En el iPhone:** abre esa dirección en **Safari**, pulsa **Compartir ⬆︎ → Añadir a pantalla de inicio**, y ya tienes el icono de WodBot.

### Primer uso

1. **Ajustes → Cuenta de WodBuster:** escribe tu email y tu contraseña de WodBuster y pulsa **Probar conexión**. Si solo tienes un box, se detecta solo.
2. **Ajustes → ¿Cuándo abre tu box las reservas?** Elige el caso de tu box:
   - **Cada día:** «cada día a las 20:00 se abren las clases de mañana».
   - **Semanal:** «el domingo a las 12:00 se abre toda la semana siguiente».
   - **Días antes:** «7 días antes», a una hora fija o a la misma hora que la clase.

   Si no lo sabes, pulsa **Preguntar a WodBuster**. Verás qué días están abiertos y cuándo abre el siguiente.
3. **Horario:** toca **＋ Mis clases** en las clases que quieras. También puedes añadirlas a mano en **Mis clases**.
4. **Avisos por email** (opcional): pon tu Gmail y una [contraseña de aplicación](https://myaccount.google.com/apppasswords). Es una contraseña especial de 16 letras y necesita la verificación en dos pasos activada. Pulsa **Enviar prueba**.
5. En **Inicio**, activa el bot. 🟢

**Primera prueba recomendada:** reserva y cancela a mano una clase poco concurrida desde **Horario** antes de confiar en el modo automático.

### El día a día

- **No voy:** marca los días o las clases a los que no irás. El bot no las reserva y, si ya estaban reservadas, las cancela antes del plazo.
- **Inicio:** muestra la cuenta atrás hasta la próxima apertura, el estado de tus próximas clases y todo lo que ha hecho el bot.
- Si cancelas una clase desde la app de WodBuster, el bot lo detecta y **no la vuelve a reservar**.

### Actualizar a la última versión

Tu copia vive en tu GitHub. Para traer las mejoras de este proyecto, abre tu copia en GitHub y pulsa **Sync fork**. Si GitHub no muestra ese botón, copia los cambios a mano. Cloudflare vuelve a desplegar solo cada vez que cambia tu copia.

---

## Cómo funciona

```
iPhone (app web) ──► Cloudflare Worker ──► Durable Object «BotDO»
                                            ├─ guarda tu configuración y tus contraseñas
                                            ├─ alarmas: se despierta 1 min antes de cada apertura,
                                            │  espera al milisegundo y reserva
                                            ├─ cada ~15 s vigila las clases llenas
                                            ├─ cada 5 min revisa las cancelaciones y los recordatorios
                                            └─ envía los emails por Gmail (SMTP)
```

- **Rapidez:** antes de cada apertura, el bot inicia sesión y deja la conexión abierta. Además se sincroniza con el reloj de WodBuster (`SegundosHastaPublicacion`) y empieza a preguntar 300 ms antes. En cuanto el horario aparece, reserva sin más pasos. Los emails salen después, para no retrasar nunca la reserva.
- **Plan gratuito de Cloudflare:** cada ejecución puede hacer como mucho 50 peticiones. Si la apertura se alarga, el bot continúa en una nueva ejecución sin perder tiempo. El consumo diario (unas 6.000 ejecuciones) queda muy por debajo del límite de 100.000.

| Acción | Llamada a WodBuster |
|---|---|
| Login | `wodbuster.com/account/login.aspx` (formulario ASP.NET + «confiar en este dispositivo») |
| Horario de un día | `/athlete/handlers/LoadClass.ashx?ticks=<medianoche UTC>` |
| Reservar | `/athlete/handlers/Calendario_Inscribir.ashx` |
| Cambiar la reserva del día | `/athlete/handlers/Calendario_Mover.ashx` (solo si lo permites en Ajustes) |
| Cancelar | `/athlete/handlers/Calendario_Borrar.ashx` |
| Lista de espera | `/athlete/handlers/Calendario_Avisar.ashx` (**experimental**) |

Si algo no cuadra con tu box, pulsa **Ajustes → Diagnóstico**. Muestra la respuesta de WodBuster para un día, sin contraseñas, y con ella se puede ajustar el bot.

**Posible problema:** WodBuster usa la protección de Cloudflare. Si en algún momento bloquea las peticiones del bot, **Probar conexión** dirá que no recibe el formulario de login.

## Personalizar el diseño

La app son tres archivos en `public/`: `index.html`, `app.css` y `app.js`.

- **Colores, bordes y letra:** cambia las variables del principio de `public/app.css` (`--acento`, `--fondo`…). Hay un tema oscuro y otro claro, que sigue el ajuste del móvil.
- **Iconos:** están en `public/icons/`. Hacen falta las medidas 180, 192 y 512 px.
- **Textos:** están en `public/app.js`.

## Desarrollo

```bash
npm install
```
```bash
npm test             # pruebas de fechas y reglas de apertura
```
```bash
npm run check        # comprobación de tipos
```

Prueba completa en local, con un WodBuster y un servidor de correo falsos:

```bash
cp .dev.vars.example .dev.vars   # y añade las líneas de "local" de abajo
```
```bash
python3 scripts/fake_wodbuster.py &
```
```bash
npm run dev
```

Líneas para `.dev.vars` en local:

```
APP_PASSWORD=prueba-local
WODBUSTER_ORIGIN=http://127.0.0.1:8790
SMTP_HOST=127.0.0.1
SMTP_PORT=2525
SMTP_TLS=off
PERMITIR_HTTP=1
```

En la app, usa la contraseña de WodBuster `bien`; cualquier otra falla.

Código:

- `src/index.ts`: punto de entrada; sirve la app y pasa `/api` al bot.
- `src/bot.ts`: el bot (Durable Object): alarmas, reservas, vigilancia, cancelaciones y API.
- `src/wodbuster.ts`: cliente de WodBuster.
- `src/planner.ts`: reglas de apertura y clases objetivo.
- `src/time.ts`: fechas y zona horaria.
- `src/smtp.ts`: envío de emails por Gmail.
