# El reloj

Fecha: 2026-11-30. Última pieza de la v1. Completa las secciones 4.1 y 5.3 a 5.5 del diseño general (`docs/2026-11-25-f1-dash-design.md`) y, donde difieren, manda este documento.

Las marcas: *(autor)* lo decidió el autor; *(propuesta)* lo decidió Claude y se aprueba o se corrige con este documento.

## 1. Para qué

Que el canal publique los avisos y la web se actualice sin que nadie corra nada a mano.

**Plazo** *(autor)*: funcionando en el GP de Abu Dabi, la última carrera con datos reales hasta 2027. La previa sale el **jueves 3/12 a las 10:00** de Argentina. La meta es desplegar el miércoles 2. La clasificación es el sábado 5 a las 11:00 y la carrera el domingo 6 a las 10:00. El canal es privado durante la prueba.

## 2. Objetivos y límites

**Objetivos:** en un fin de semana sin sprint, publicar previa, clasificación, hora de largada y resultado de la carrera; descargar calendario, clasificación, grilla, resultado, tablas y paradas; actualizar la web; avisarle al autor lo que falle.

**Anti-objetivos.** Cualquiera de estos es un fracaso aunque el resto funcione:

- publicar dos veces el mismo aviso;
- publicar o mostrar una tabla de campeonato que no cierra con los resultados;
- publicar avisos de carreras anteriores a la activación.

**Fuera de esta entrega:**

- **Sprint** *(propuesta)*: no se descargan la clasificación sprint, la sprint ni su grilla. Abu Dabi no tiene sprint y el próximo es en 2027, así que no habría cómo probarlo con datos reales. Va en una entrega antes de la temporada 2027. La decisión de avisos y los mensajes ya existen.
- Corregir solo un resultado que la fuente cambia después. Se arregla con `npm run seed -- --remote`. Los avisos publicados no se editan.
- GitHub Actions y el plan pago.
- La clasificación desde OpenF1. El Worker de medición la puede medir en Abu Dabi, como cambio aparte.

**Restricciones:** plan gratis de Cloudflare (10 ms de CPU por ejecución de un Worker; ver §12, 50 pedidos externos y los cupos diarios de D1). El repo es público: ningún id de chat ni secreto se commitea.

## 3. Enfoques

La descarga queda en el Worker, no en una GitHub Action *(autor, 2026-11-30)*. En Qatar, desde Cloudflare llegaron todos los datos medidos. La decisión abierta era cómo rearmar la web: en la Mac del autor, solo el cálculo de rearmar todo tarda unos 9 ms en caliente y 14 ms la primera vez, sin contar la lectura de unas 2.900 filas.

- **A. Por partes, una por ejecución (elegido por el autor).** Solo se rearma lo que cambió y todo queda en el Worker. La web tarda unos minutos más y hay que llevar la lista de partes pendientes. No garantiza que cada parte entre en 10 ms.
- B. Todo junto en una ejecución aparte. Reutiliza el código actual, pero probablemente se pase del límite, y un reintento fallaría igual.
- C. Rearmar en una GitHub Action. Sin problema de CPU, pero suma una pieza, credenciales en GitHub y demoras.

## 4. Qué hace una ejecución

Un cron por minuto (`* * * * *`). La hora es la programada del cron. Cada ejecución hace **una sola clase de trabajo**, la primera que corresponda:

1. **Un aviso**, si hay alguno para mandar.
2. **Descargas**, si toca alguna: como mucho una de Jolpica y una de OpenF1.
3. **Una parte de la web**, si hay pendientes.

Así los avisos nunca esperan a la web y, salvo cuando uno falla, no se suman costos de CPU en una misma ejecución. Si no hay nada, termina.

Un aviso fallido no frena el resto *(autor, 2026-11-30, al aprobar el plan)*: si Telegram lo rechaza o el mensaje no se puede armar, la ejecución sigue con las descargas. Si no, el reintento de cada minuto las bloquearía. Tampoco tapa a los avisos de atrás: si no se puede armar o Telegram responde 400 (un problema de ese texto), se prueba con el siguiente. Un 401, 403 o 429 vale para todo el canal y ahí se corta. El que no salió se reintenta una vez cada 5 minutos, no en cada ejecución, para que su CPU no se sume siempre a las descargas y a la web.

Dos funciones puras deciden, sin I/O y con `ahora` como parámetro: `decideNotices`, que ya existe, y una nueva para las descargas. Ahí van los tests de la lógica.

**Qué se lee cada minuto** *(propuesta)*: solo las sesiones que empezaron hace 73 horas o menos o que empiezan en las próximas 48, los avisos ya reclamados, y qué datos hay de esas rondas. Nunca la temporada entera. Consecuencia: **a las 72 horas el reloj abandona una sesión**. Un aviso de resultado cuyos datos aparezcan después no se publica. La hora extra de lectura sirve solo para avisarle una vez al autor qué dato quedó sin cargar *(autor, 2026-12-07)*; la alerta de atraso de las 6 horas dice hasta cuándo se sigue probando. Esto cambia el "los avisos de resultado no vencen" del diseño general.

## 5. Descargas

| Dato | Fuente | Desde | Cada | Hasta |
|---|---|---|---|---|
| Clasificación | Jolpica | inicio + 60 min | 2 min; 30 min pasadas 6 h | que llegue, o 72 h |
| Tiempos de la clasificación, si Jolpica no los trajo | OpenF1 `session_result`, `session_key` de la clasificación | inicio + 60 min, con la clasificación guardada | 5 min; 30 min pasadas 6 h | que lleguen, o 72 h |
| Grilla de carrera | OpenF1, `session_key` de la clasificación | 3 h antes de la largada | 5 min | que llegue, o la largada |
| Resultado de carrera | Jolpica | inicio + 120 min | 2 min; 30 min pasadas 6 h | que llegue, o 72 h |
| Tabla de pilotos, después la de constructores | Jolpica | con el resultado guardado | igual que el resultado | que cierre, o 72 h |
| Paradas | Jolpica | con las dos tablas guardadas | igual que el resultado | que lleguen, o 72 h |
| Calendario | Jolpica | 24 h desde la última carga buena | 10 min hasta que salga | — |

- Las "6 h" se cuentan desde el fin nominal (la columna "Desde" del resultado).
- 2 minutos es el ritmo que se midió en Qatar *(propuesta; el diseño general decía 5)*. La grilla pasa de 10 a 5 minutos porque OpenF1 también da 429 desde Cloudflare.
- Las paradas ceden el turno a cualquier otro dato de sesión: no alertan y son lo menos urgente.
- Las de Jolpica de una carrera van en fila: una por vez, en el orden de la tabla. Si toca más de una de Jolpica en el mismo minuto, gana la sesión sobre el calendario y, entre sesiones, la más nueva. La grilla usa el cupo de OpenF1, así que no compite.
- El calendario se pide para el año en curso y para el siguiente (la cuenta regresiva de la web, sección 6.1 del diseño general), un año por ejecución. Una respuesta vacía no borra nada y cuenta como carga buena: es un calendario sin publicar. A OpenF1 se le piden los `session_key` solo si a una sesión de los próximos 14 días le falta.

**Tiempos de la clasificación** *(autor, 2026-11-30)*. La de Qatar 2026 llegó de Jolpica con los 22 puestos y ningún tiempo, y dos días después seguía igual. Si ninguna fila trae tiempos, se completan Q1, Q2 y Q3 desde OpenF1, cruzando por número de auto; puestos, pilotos y equipos quedan los de Jolpica. Se dan por completos cuando OpenF1 trae al menos 18 autos y el primero tiene Q3. En Qatar, los 22 puestos de las dos fuentes coincidían. La grilla les gana el turno de OpenF1. La carga manual (`seed`) vuelve a guardar lo de Jolpica y borra esos tiempos.

**Las tablas se controlan antes de guardar** *(autor)*. Desde la largada, Jolpica sirve tablas rotuladas con la ronda nueva y datos de la anterior. Cada tabla se guarda solo si ya está el resultado de la carrera y sus puntos son los de la ronda anterior más lo repartido en la fecha. Es la regla que hoy frena el aviso (`standingsAddUp`); se aplica también al guardado, así que la web y `/campeonato` tampoco ven una tabla vieja. Una sanción de puntos la deja afuera: el reloj avisa al autor, que resuelve a mano. La carga manual (`seed`) no cambia.

**Resultados a medias** *(autor, 2026-11-30)*: una clasificación o un resultado con menos de 18 filas (corren 22) se toma como pendiente.

**Respuestas que no son un error** *(propuesta)*: vacía, 404, 429, 5xx, un cuerpo cortado, tiempo agotado y el 401 que da OpenF1 durante una sesión en vivo. Se reintenta en el próximo turno, sin alertar.

**Grilla:** se guarda solo la de OpenF1, con 18 autos o más. Si no llegó a la largada, el aviso usa el orden de la clasificación con la aclaración, como ya hace el mensaje.

## 6. Avisos

- Tabla nueva `notices` con la clave como primary key.
- **La clasificación espera sus tiempos** *(autor, 2026-11-30)* hasta 6 h después del fin nominal. Después sale solo con los puestos, sin columna de tiempos.
- **Orden:** armar el mensaje, reclamar la clave (`insert … on conflict do nothing returning`) y mandar. Así, el trabajo pesado pasa antes del reclamo y un corte por CPU no pierde el aviso.
- Un aviso por ejecución. Si hay varios, salen en minutos seguidos, en orden.
- Para armarlo se carga solo lo que usa: calendario y sesiones de la temporada, pilotos, equipos, resultados y grilla de la ronda, y tablas de esa ronda y la anterior.
- **Si Telegram no lo publica** *(propuesta)*: con un rechazo 4xx (incluido el 429) es seguro que no salió, así que se libera la clave y se reintenta. Con un 5xx o sin respuesta puede haber salido: la clave queda reclamada y se avisa al autor con la clave, para que lo revise.
- **Activación:** `NOTIFY_FROM` en `vars`, con valor `2026-12-01T00:00:00Z`. Solo hay avisos de sesiones desde esa fecha. Si falta `NOTIFY_FROM` o `CHANNEL_ID`, o la fecha no se puede leer, no se reclama ni se manda nada; las descargas siguen.

## 7. La web por partes

Tabla nueva `pending`: la parte y cuántas veces se intentó.

| Se guarda | Partes que se anotan |
|---|---|
| Clasificación, o sus tiempos | página de la carrera |
| Resultado de carrera | página de la carrera, inicio |
| Una tabla de campeonato | inicio, campeonato, stats |
| Paradas | página de la carrera |
| Grilla | ninguna: la web no la muestra |
| Calendario con cambios | inicio, campeonato, stats y todas las páginas de carrera de esa temporada. Si es la temporada siguiente, solo el inicio |
| Calendario sin cambios | ninguna |

- **Temporada nueva** *(autor, 2026-11-30)*: con cada resultado de carrera se anotan además las páginas del calendario que todavía no existen. Sin esto, las de 2027 no se crearían si el calendario no vuelve a cambiar.
- Las partes se anotan **antes** de guardar los datos: si algo se corta en el medio, a lo sumo se rearma de más.
- Una parte que se vuelve a anotar empieza de cero. Si pasa mientras se está armando, queda pendiente.
- Una parte por ejecución, primero la de menos intentos. El intento se suma antes de armarla, así una que falle o se corte pasa atrás y no traba al resto. Se borra de la lista cuando quedó guardada.
- Cada parte lee solo lo que usa. Los JSON no cambian de forma: para los mismos datos, rearmar por partes da lo mismo que `buildSnapshots`, que sigue para los scripts.
- Con una parte por minuto, una carrera completa tarda unos minutos en verse. Un cambio de calendario puede tardar media hora.

## 8. Alertas al autor

Van a `ADMIN_CHAT_ID` por privado, sin secretos ni URLs con el token. Para no repetirlas se reclaman en `notices`, como los avisos.

- **Dato que no llegó** *(autor)*: clasificación, sus tiempos, resultado o tablas pasadas 6 h del fin nominal. Una vez por dato. El reloj sigue probando cada 30 min. No hay alerta por 429.
- **Error** (respuesta que zod rechaza, un 4xx que no está en la lista de la sección 5, falla de la base, rechazo de Telegram): como mucho una por hora.
- Si Cloudflare corta una ejecución por CPU, esa ejecución no puede avisar. Con una parte de la web sí se nota después: si ya lleva 3 intentos, se avisa antes de volver a armarla, una vez por día y por parte. Lo demás se ve en los logs.
- Si la base está caída no se puede reclamar la alerta: sale igual, solo en el minuto en punto.
- En las tablas, el aviso de atraso aclara que pueden haber llegado y no cerrar, por ejemplo por una sanción.
- La ejecución nunca termina con una excepción sin atrapar, y cada una que hace algo deja una línea de resumen en el log. Si el cron no puede llamar al reloj (§12), la alerta la manda el cron, con el mismo cupo de una por hora; el minuto siguiente se reintenta.

## 9. Cómo se prueba

- TDD en las funciones puras y en el guardado, con una D1 local.
- **Ensayo de Qatar:** un test corre el reloj minuto a minuto sobre ese fin de semana, con fuentes simuladas que entregan los datos a la hora en que se midieron, incluida la tabla vieja real. Se esperan cuatro avisos, uno por vez cada uno, ninguna tabla vieja guardada y ninguna parte pendiente al final. Usa las respuestas reales que guardó el Worker de medición; las paradas se bajan aparte como fixture.
- **En producción, antes del jueves:** con `wrangler tail`, anotar partes en `pending` y mirar la CPU de cada una, y la de una descarga de calendario. Si se da un aviso rechazado, mirar también esa ejecución. Si una parte no entra, primero se le recorta la lectura. El respaldo es `npm run snapshots -- --remote`.

## 10. Publicación

1. **A cargo del autor:** el bot como administrador del canal privado, y cargar `CHANNEL_ID` y `ADMIN_CHAT_ID` con `npx wrangler secret put`. El id del canal es el número que empieza con `-100`; se ve en la dirección de Telegram Web con el canal abierto.
2. Migración remota, cron en `wrangler.jsonc` y `npm run deploy`.
3. Antes del jueves, un mensaje de prueba al canal, con el OK del autor.
4. README y las secciones 5.3, 5.5 y 9 del diseño general, al día.

Para apagarlo: quitar `CHANNEL_ID` frena los avisos; desplegar con `"triggers": { "crons": [] }` frena todo (sin esa línea, Cloudflare conserva el cron).

El Worker de medición sigue hasta después de Abu Dabi. Si el reloj recibe muchos más 429 que los medidos en Qatar, apagarlo es lo primero, porque pueden compartir IP *(propuesta)*.

## 11. Queda al builder

Nombres y estructura de archivos, la forma exacta de las tablas nuevas y de dónde se guarda la hora de la última carga del calendario, las consultas de cada parte, los textos de las alertas y cómo se arma el ensayo.

## 12. Dónde corre (agregado el 2026-11-30, tras medir en producción)

**Lo medido con el reloj en un Worker común:** 25 a 54 ms de CPU por parte de la web, 25 ms la carga del calendario y 6 a 22 ms las ejecuciones sin trabajo. Todas terminaron `ok`, pero el límite es de 10 ms y Cloudflare solo tolera excesos ocasionales. En local, en caliente, eran 2,7 ms sin trabajo y 4 a 8 ms por parte: casi todo es consultar D1.

**Decisión** *(autor: nada pago)*: `tick` corre dentro de un único Durable Object SQLite (`Clock`), y el cron solo le pasa la hora programada. La lógica, la base y los secretos no cambian. No usa el almacenamiento del objeto.

**Enfoques:**
- **A. Durable Object (elegido).** Cambio chico y mucho margen.
- B. Reemplazar Drizzle por SQL directo. Baja la CPU, pero no había cómo asegurar que alcanzara.
- C. Plan pago. Descartado por el autor.

**Cómo se verificó:** la documentación de Cloudflare se contradice (la de Durable Objects da 30 s sin distinguir planes y remite a la de Workers, que dice 10 ms en el gratis). Con un Worker descartable en la cuenta del autor: en el objeto, 250 ejecuciones de unos 115 ms y 40 de unos 575 ms respondieron todas bien; la carga de 115 ms en un Worker común dio 250 de 250 cortadas (`exceededCpu`). Es lo observado ese día: si Cloudflare cambia, se ve como `exceededCpu` en los logs y la alerta de las partes atascadas (§8).

**En producción, desde el cron (2026-11-30, 14:41 a 14:49 UTC):** 8 ejecuciones del objeto, todas `ok`: 21 a 53 ms de CPU en las cuatro partes de la web y 9 a 12 ms sin trabajo; el cron, 0 ms. La primera llamada, recién desplegado el objeto, falló con un `internal error` de Cloudflare antes de dejar logs; la ejecución siguiente anduvo. Se supone que fue el estreno del objeto, sin confirmar.

La web y el bot siguen en el Worker común. Trabajo por partes, una clase de trabajo por ejecución y reintentos cada 5 minutos quedan como están.
