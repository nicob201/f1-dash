# F1 Dash

Canal de Telegram con los avisos de cada fin de semana de Fórmula 1 y un panel web con la temporada en curso. Todo en un Cloudflare Worker con D1, sin costo.

Proyecto de un fan. No es un sitio oficial de la Fórmula 1. Datos: Jolpica y OpenF1. Trazados de circuitos: [bacinger/f1-circuits](https://github.com/bacinger/f1-circuits) (MIT, © Tomislav Bacinger).

- Diseño: `docs/2026-11-25-f1-dash-design.md`
- Planes: `docs/superpowers/plans/`

**Estado:** el bot contesta `/proxima`, `/ultima` y `/campeonato` por privado, la web está completa y el reloj (descarga de datos, avisos en el canal y actualización de la web) está desplegado. Se probó en vivo con el GP de Abu Dabi 2026, sin fallas. También descarga la sprint, probada solo con respuestas guardadas: la primera prueba en vivo será en 2027. El canal por ahora es privado, para probarlo con pocas personas.

## Comandos

```bash
npm install
npm run dev              # la web y la API con la D1 local, en http://localhost:5173
npm run build            # compila el front y el Worker en dist/
npm test                 # parsers con respuestas reales y guardado contra una D1 local
npm run typecheck
npx wrangler d1 migrations apply f1-dash --local
npm run seed             # carga la temporada 2026 en la base local (tarda unos minutos)
npm run seed -- --remote # en la base de Cloudflare (ver abajo)
npm run snapshots        # rearma los datos de la web sin descargar nada (también con -- --remote)
npm run circuits         # carga trazados y datos de los circuitos, una vez (también con -- --remote)
npm run avisos -- race-result 21  # muestra un mensaje armado con la base local
npm run avisos -- --mi-chat       # id de tu chat privado con el bot
npm run avisos -- race-result 21 --enviar  # te lo manda a ese chat
npm run webhook -- https://…workers.dev    # conecta el bot con el Worker desplegado
```

## Despliegue

El Worker y la base D1 `f1-dash` ya están en Cloudflare (el `database_id` está en `wrangler.jsonc` y `wrangler.seed.jsonc`).

```bash
npx wrangler d1 migrations apply f1-dash --remote   # si hay migraciones nuevas
npm run snapshots -- --remote                       # si cambió la forma de los datos de la web
npm run deploy                                      # compila y despliega
```

Desplegar siempre con `npm run deploy`: `wrangler deploy` a secas publica el último build. `dist/` tiene una copia de `.dev.vars` y está ignorado por git.

Los secretos del Worker (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`) se cargan con `npx wrangler secret put`. Para que `/start` muestre la web, `WEB_URL` va como secreto (`npx wrangler secret put WEB_URL`), así la dirección no queda en el repo. Para el canal, `CHANNEL_LINK` en `vars` de `wrangler.jsonc` (lo cargado solo en el panel de Cloudflare lo borra el próximo deploy). `CHANNEL_LINK` también muestra el botón de Telegram en la web: `@canal` o un enlace `https://t.me/…`. Mientras el canal sea privado conviene no cargarlo: con un enlace de invitación, cualquiera que entre a la web podría sumarse.

Para enviar, `.dev.vars` (ignorado por git) necesita `TELEGRAM_BOT_TOKEN` y `ADMIN_CHAT_ID`. `--enviar` se niega a mandar a un canal o grupo.

`package.json` deniega los scripts de instalación (`allowScripts`): `esbuild` y `workerd` funcionan con sus binarios opcionales.

## El reloj

Un cron por minuto, que le pasa la hora a un Durable Object (`Clock`): ahí el plan gratis no corta a los 10 ms de CPU (medido el 2026-11-30). Cada ejecución hace una sola clase de trabajo: manda un aviso, hace las descargas que toquen o rearma una parte de la web. El detalle está en `docs/superpowers/specs/2026-11-30-reloj-design.md`.

- `NOTIFY_FROM` (en `vars`): solo hay avisos de sesiones desde esa fecha.
- `CHANNEL_ID` y `ADMIN_CHAT_ID` van como secretos (`npx wrangler secret put`). Sin `CHANNEL_ID` no se publica nada; sin `ADMIN_CHAT_ID`, las alertas solo quedan en el log. El bot tiene que ser administrador del canal.
- Para frenar los avisos, `npx wrangler secret delete CHANNEL_ID`. Para apagar el reloj, dejar `"triggers": { "crons": [] }` en `wrangler.jsonc` y desplegar. Sacar la línea no alcanza: Cloudflare conserva el cron anterior.
- `npx wrangler tail` muestra una línea `reloj …` por cada ejecución que hizo algo. Cuando un dato de OpenF1 todavía no está, otra línea `openf1 not-yet: …` dice el motivo.
- Los avisos ya mandados están en la tabla `notices`. Para volver a mandar uno dudoso, borrar su fila mientras todavía le toque salir; para saltear uno, insertarla.
- Un dato que no llega a las 6 h del fin de su sesión manda una alerta que dice hasta cuándo se sigue probando. A las 72 h del inicio el reloj lo abandona y avisa, una sola vez, qué quedó sin cargar.
- Al cargar un calendario, si trae un GP o un circuito sin nombre en castellano, o un circuito sin trazado, avisa una vez qué falta y cómo sumarlo.
- Si Jolpica publica la clasificación sin tiempos, los completa con OpenF1; el aviso los espera hasta 6 h. `npm run seed` los conserva mientras Jolpica siga sin tiempos.
- Sprint: el aviso de la clasificación sprint sale solo antes de la sprint, y el de su resultado, solo antes de la carrera. Después el dato se carga igual en la web, sin avisar. Detalle en `docs/superpowers/specs/2026-11-30-sprint-design.md`.
- La clasificación sprint sale de OpenF1 y cada auto se identifica por su número. Si uno no se conoce, espera al resultado de la sprint (el log dice cuáles faltan).
- Al desplegar la sprint por primera vez, correr una vez `npm run snapshots -- --remote`: las páginas ya guardadas no tienen la sección «Clasificación sprint».

## Decisiones sobre las fuentes

- **Solo el reloj y la carga inicial consultan las fuentes.** La web y el bot leen la base.
- **Jolpica** no tiene la clasificación sprint: sale de OpenF1. La clasificación de Qatar 2026 llegó sin tiempos; los puestos coincidían con los de OpenF1. Responde 403 al `User-Agent` por defecto de Node y puede responder 429 antes de lo documentado.
- **OpenF1** responde 404 cuando todavía no hay datos.
- **Cruce:** las sesiones, por tipo y hora con 12 horas de tolerancia; los pilotos, por número de auto.
- **Guardado:** cada ronda se reemplaza entera para que entren las correcciones, y una respuesta vacía no borra nada.
