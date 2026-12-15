# Fixtures de Nexus App

La forma del JSON sale de `InspectionResult.toJson` (Nexus App, `onestop/flightcore`).
Todavía no hay un archivo real de campo: las pruebas lo construyen con la fábrica
`flight_json` de `tests/test_singlestop_nexus_source.py`.
Cuando haya uno real, se añade aquí (sin datos de clientes) y se prueba contra él.
