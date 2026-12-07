# F1 Dash: la sprint en el reloj

Completa lo que quedó afuera en `2026-11-30-reloj-design.md` §2. Donde no dice nada, mandan ese documento y el diseño general.

Cada decisión marcada *(autor)* la tomó el autor el 2026-11-30. Las marcadas *(propuesta)* son de Claude y valen cuando el autor aprueba el documento.

## 1. Para qué

Dejar F1 Dash listo para los fines de semana con sprint de 2027. No es opcional: una tabla de campeonato se guarda solo si cierra con lo repartido en la sprint y la carrera. Sin el resultado de la sprint, en esos fines de semana quedan frenados las tablas, la web del campeonato y el aviso de la carrera.

**Objetivos:** que el reloj descargue la clasificación sprint, su grilla y el resultado; que salgan los tres avisos que ya existen; que la web muestre la sprint completa.

**No entra:** otros cambios en los mensajes, datos en vivo, ni la sprint en `/ultima`.

**Sería un fracaso** *(propuesta)*: un aviso que llegue tarde y confunda, un piloto mal identificado, o que la sprint frene el resultado de la carrera.

**Restricciones:** plan gratis, todo en el servidor. No hay otra sprint en 2026: la primera prueba en vivo es en 2027. Se desarrolla en una rama y **se despliega después del 6/12** *(propuesta)*, para no tocar el reloj antes de la última prueba en vivo.

**Lo que ya existe:** las sesiones y sus claves de OpenF1 en el calendario, las tablas de la base, la decisión y los textos de los tres avisos, el resultado de la sprint en la página de la carrera, el cálculo del campeón con sprints y la carga manual (`seed`).

## 2. Enfoques

Las descargas siguen el esquema del reloj; no hay motivo para otro mecanismo. La decisión es **qué hacer con un número de auto que la base no conoce** (una sprint en la ronda 1, o un piloto que debuta en un fin de semana con sprint). OpenF1 identifica por número; la base, por el identificador de Jolpica.

| Enfoque | A favor | En contra |
|---|---|---|
| **A. Esperar a que Jolpica identifique al piloto** *(elegido, autor)* | Sin pedidos ni fuentes nuevas; nadie se identifica adivinando | La identificación llega con el resultado de la sprint: la web se completa, pero ese aviso se pierde |
| B. Pedir la lista de pilotos a OpenF1 | El aviso podría salir a tiempo | Otro pedido a una fuente que da 429; hay que cruzar por nombre, y un error duplica un piloto en tablas y stats |

Descartado: cargar los pilotos a mano, porque depende de la Mac.

## 3. Descargas

| Dato | Fuente | Desde | Cada | Hasta |
|---|---|---|---|---|
| Clasificación sprint | OpenF1 `session_result`, clave de la clasificación sprint | su inicio + 45 min | 5 min; 30 min pasadas 6 h | que llegue, o 72 h |
| Grilla de la sprint | OpenF1 `starting_grid`, la misma clave | 3 h antes de la sprint | 5 min | que llegue, o el inicio de la sprint |
| Resultado de la sprint | Jolpica `/{temporada}/{ronda}/sprint` | su inicio + 60 min | 2 min; 30 min pasadas 6 h | que llegue, o 72 h |

- Se guardan con 18 filas o más. La clasificación sprint, además, con el SQ3 del primero *(propuesta)*.
- **Turno de OpenF1** *(propuesta)*: se hace un pedido por ejecución y gana la sesión más nueva. La grilla de la sprint y la clasificación sprint caerían siempre en los mismos minutos, y una taparía a la otra. La grilla de la sprint corre **un minuto corrida** (minutos 1, 6, 11… desde su inicio de ventana).
- **La sprint va antes que las tablas** *(autor, 2026-12-07; reemplaza a «las tablas esperan a la sprint»)*: si las dos tocan en la misma ejecución, el turno de Jolpica es para la sprint. Así un resultado de sprint muy atrasado no lo pierde contra unas tablas que no pueden cerrar sin él. Las tablas se piden igual: antes de la sprint no cierran y no se guardan, y si la sprint se cancela no frenan el resultado de la carrera.
- **Descalificados:** la clasificación sprint los marca `DSQ`, como se aprobó el 2026-11-26. Hoy `sprintQualiRows` ignora ese dato.

### Quién es cada auto (clasificación sprint)

- Primero valen los pilotos del **resultado de la sprint de esa ronda**, si ya está: es la lista exacta del fin de semana. Para el resto, los pilotos guardados de la temporada.
- Un número desconocido, o que tienen dos pilotos guardados, es **sin identificar** *(propuesta)*. Con uno solo así no se guarda nada: se reintenta y el log dice qué autos faltan. No es un error ni alerta por sí solo.
- **Corrección** *(propuesta)*: al guardar el resultado de la sprint, si la clasificación sprint ya está, se reescriben su piloto y su equipo según el número de auto de ese resultado. Puestos y tiempos no cambian, y un auto que no figure queda igual. Si el cambio dejara dos filas del mismo piloto, no se toca nada.
- **Límite:** un número conocido que cambió de piloto o de equipo puede salir con el dato anterior en el aviso. La web se corrige con lo de arriba; el aviso no.

## 4. Avisos

| Aviso | Sale | Se descarta |
|---|---|---|
| Clasificación sprint | cuando está guardada | desde el inicio de la sprint *(autor)* |
| Largada de la sprint | a la hora de la sprint | pasados 30 min (como hoy) |
| Resultado de la sprint | cuando está guardado | desde el inicio de la carrera *(propuesta)* |

- Descartar el aviso **no frena la descarga**: el dato se sigue buscando hasta las 72 h y se carga en la web, sin avisar *(autor)*.
- Si la ronda no tiene guardada la sesión que marca el límite, no hay descarte *(propuesta)*.
- La largada sin grilla de OpenF1 usa el orden de la clasificación sprint, con la aclaración; sin ninguna, sale solo el título. Así ya funciona.
- En una ronda 1 con sprint puede haber grilla y ningún piloto cargado: saldría con números de auto, como hoy en la carrera *(propuesta: no cambiarlo)*.

**Alertas:** la clasificación sprint y el resultado de la sprint se suman a la alerta de dato atrasado, a las 6 h del fin nominal *(propuesta)*. La de la clasificación sprint llega bastante antes de la sprint y aclara que, si no aparece antes, el aviso no sale. La grilla no alerta.

## 5. Web

- Sección nueva **«Clasificación sprint»** en la página de la carrera, debajo de «Clasificación», con las mismas columnas y los encabezados SQ1, SQ2 y SQ3. Solo aparece si hay datos *(autor)*.
- Guardar la clasificación sprint o el resultado de la sprint anota solo la página de esa carrera. El inicio, el campeonato y las stats cambian con las tablas, que llegan con la carrera.
- El JSON de la carrera suma un campo. La página **tolera que falte** *(propuesta)*, porque las páginas ya guardadas no lo tienen.
- Producción ya tiene la clasificación sprint de 2026, de la carga manual. Al desplegar se corre una vez `npm run snapshots -- --remote` para que se vea.

## 6. Cómo se prueba

- TDD en la decisión de avisos, el plan de descargas y el guardado, con una D1 local.
- **Ensayo de un fin de semana con sprint**, como el de Qatar, sobre la ronda 17 de 2026, de la que ya hay respuestas reales de la clasificación sprint, su grilla y el resultado. Casos: todo a tiempo (los avisos salen una vez cada uno y en orden), OpenF1 que responde recién después de la sprint (sin aviso de clasificación sprint, pero en la web), y resultado de la sprint muy atrasado (las tablas igual se guardan y sale el aviso de la carrera).
- Los horarios de llegada del ensayo son supuestos: **no se midió** cuánto tardan las fuentes en una sprint.
- La sección nueva se revisa en el navegador, también a ancho de celular.

## 7. Riesgos

- OpenF1 dio 429 a casi todos los pedidos desde Cloudflare en Qatar. La clasificación sprint solo existe ahí: **puede no llegar a tiempo, o no llegar**. El diseño lo tolera; no lo resuelve.
- Sin prueba en vivo hasta 2027. El primer fin de semana con sprint conviene seguirlo con los logs.

## 8. Queda para quien lo construya

Nombres, forma de los tipos, el texto exacto de la alerta y qué respuestas se guardan como fixtures para el ensayo.
