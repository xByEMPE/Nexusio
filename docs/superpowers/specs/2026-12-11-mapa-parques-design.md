# Mapa de parques en Sitios — diseño corto

Estado: aprobado (2026-12-11).

## Intención
El admin quiere ver en el portal dónde está cada parque eólico de México (catálogo `nexus-01`, 79 parques con
coordenadas): primero un mapa y debajo la lista de parques que ya existe. Solo el sitio de cada parque, nunca las turbinas.

## Enfoques
- **Capa GeoJSON con agrupación de MapLibre (elegido).** Un punto por parque; a nivel país los cercanos se agrupan
  en un círculo con número de parques. Reutiliza MapLibre, el estilo NEXUS y el botón Satélite.
- Marcadores HTML (como las turbinas): sin agrupación; en el Istmo de Oaxaca ~20 parques se encimarían. Descartado.
- Mapa estático/imagen: sin zoom ni clic. Descartado.

## Diseño
- Página `/admin/inspecciones/sitios`: mapa arriba, lista actual abajo; el mapa respeta el filtro de organización.
- Parques con coordenadas idénticas (Amistad I–IV, La Venta I–III, Tres Mesas I–IV…) forman un solo punto con número.
- Cursor encima: nombre, estado · municipio, número de máquinas (o «N parques» y sus nombres).
- Clic en un parque → su página. Clic en un punto con varios → panel con la lista de esos parques (enlaces).
  Clic en un grupo de país → acerca el mapa.
- Sitios sin coordenadas: aviso bajo el mapa con sus nombres.
- Solo admin: la página de Sitios exige rol admin y el enlace «Sitios» se oculta a técnicos. La página de detalle de
  un sitio sigue abierta al personal (la enlazan los proyectos). Restringir en la base qué parques lee un técnico es
  un cambio aparte, pendiente.

## Queda al constructor
Colores y tamaños del punto dentro de la paleta NEXUS; radio y zoom máximo de agrupación.
