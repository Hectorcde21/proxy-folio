# Finance Copilot: guía para agentes

## Reglas de trabajo
- Trabaja de forma secuencial: una llamada a herramienta cada vez y espera su resultado. No paralelices herramientas ni delegues en subagentes.
- Haz cambios acotados. Busca símbolos con `rg` antes de abrir archivos y lee solo los rangos necesarios; evita volcar archivos grandes o pedir respuestas extensas al modelo.
- Conserva cualquier cambio del usuario que no pertenezca a la tarea. No sobrescribas datos ni limpies archivos que no hayas creado.
- Antes de editar, comprueba el estado de Git y el contexto del código. Al terminar, revisa el diff para confirmar que solo contiene los cambios previstos.

## OpenCode, NVIDIA y timeouts
- La API de NVIDIA puede fallar o tardar aunque el proceso local siga activo. Divide el trabajo en pasos pequeños y verificables: inspección, una edición coherente y una comprobación corta.
- Mantén los prompts breves y centrados en el objetivo inmediato. No incluyas archivos completos, historial extenso ni datos financieros personales si bastan símbolos, fragmentos o cifras agregadas.
- Evita llamadas de red, instalaciones, builds completos y búsquedas amplias salvo que sean necesarias. Prefiere comprobaciones locales y dirigidas.
- Si una llamada agota el tiempo, comprueba primero si el comando, servidor o importación terminó y qué estado dejó. No repitas a ciegas operaciones que puedan guardar datos o duplicar acciones. Reintenta una sola vez con menos contexto o trabajo más pequeño; si persiste, conserva el progreso y comunica el bloqueo con el último resultado verificable.
- No aumentes timeouts ni repitas solicitudes al proveedor para ocultar el problema. Los timeouts del agente/modelo y los de las llamadas HTTP del servidor son capas distintas.
- No pegues ni registres claves de NVIDIA u otros proveedores. El backend guarda la configuración del proveedor y llama a servicios externos; minimiza el resumen financiero enviado y no expongas credenciales en frontend, logs, errores, diffs o respuestas.

## Arquitectura y entorno
- **Frontend**: `index.html`, `styles.css` y `app.js`; JavaScript y CSS vanilla, sin bundler ni paso de compilación.
- **Backend**: `server.py`; servidor HTTP de la biblioteca estándar en `127.0.0.1:4173`, API de cuentas/cartera, cotizaciones e importación PDF (requiere `pypdf`).
- **Datos**: SQLite en `%LOCALAPPDATA%\FinanceCopilot\finance_copilot.sqlite3`. Contiene información financiera personal: no la modifiques directamente con SQL para “arreglar” saldos o movimientos; usa la aplicación/importador y conserva una copia antes de cualquier intervención de datos autorizada.
- **Ejecución local**: desde la raíz, `python server.py`; abre `http://127.0.0.1:4173`. No uses Live Server como sustituto del backend. `README.md` documenta Python 3.9 o posterior.
- **Entorno habitual**: Windows y PowerShell 5.1. Usa rutas Windows en comandos; no uses `&&` ni `||`. Encadena con `;` y comprueba `$LASTEXITCODE` tras comandos externos.

## Estado, seguridad y privacidad
- Las escrituras protegidas validan origen, sesión por cookie y token `X-CSRF-Token`. Mantén esas comprobaciones en rutas `POST` y `PUT`.
- Nunca devuelvas `agent_settings.api_key` al navegador. No registres credenciales ni datos bancarios completos.
- Si añades campos al estado de cartera en `app.js`, revisa en conjunto `persistenceSnapshot`, `stateFromDatabase` y `lockApplication`, además de `validate_portfolio_state`, `read_portfolio_data` y `write_portfolio_data` en `server.py`. Añade o actualiza pruebas de migración, persistencia y validación.
- Conserva el aislamiento entre cuentas y el comportamiento de cierre de sesión; no hagas fallbacks que muestren el estado de otra cuenta.

## Importaciones y reglas financieras
- El importador bancario de `app.js` acepta CSV; el backend puede extraer movimientos de PDF. Reutiliza esos flujos en vez de escribir filas a mano.
- Al deduplicar, compara fecha, descripción, tipo e importe y conserva la multiplicidad: dos operaciones legítimas idénticas en la misma fecha no son necesariamente duplicados. Conserva también las claves de filas importadas y los saldos por cuenta con su fecha.
- Comprueba cada importación contra el total, saldo y rango de fechas del extracto. No confundas el saldo final de una cuenta o una fecha concreta con el balance histórico de todas las cuentas.
- `isPersonalCashflowMovement` debe excluir compras/ventas de activos, `Movimientos excluidos` y traspasos internos o a brókers para no contarlos como gasto/ingreso personal. No excluyas Bizums ni transferencias personales recibidas sin evidencia de que sean duplicados o traspasos propios.
- Empareja traspasos con sus contrapartidas por datos suficientes; no elimines movimientos para forzar una conciliación. No inventes ingresos, saldos de apertura ni ajustes: presenta la diferencia pendiente hasta verificar su causa.
- `tradeRepublicCashBalance` calcula efectivo estimado del bróker; evita que un bróker sin depósito inicial reste liquidez bancaria real. Distingue efectivo estimado de saldos bancarios importados y respeta sus fechas.
- Los flujos netos históricos, la liquidez actual, las posiciones abiertas y la rentabilidad realizada son magnitudes distintas. No las presentes como equivalentes al conciliar el patrimonio.

## Interfaz
- Mantén los textos visibles en español y los formatos numéricos/fechas `es-ES`.
- Conserva la compatibilidad con tema claro/oscuro (`:root[data-theme="dark"]`) y privacidad: importes sensibles deben seguir usando `data-sensitive`.
- Sigue los patrones existentes de accesibilidad, estados vacíos, errores de importación y confirmación/deshacer cuando corresponda.

## Verificación
- JavaScript: `node --check app.js` (también es válido `node -c app.js`).
- Backend: `python -m py_compile server.py`.
- Pruebas backend: `python -m unittest test_server.py`; usan una base de datos temporal.
- Cambios acotados: ejecuta la comprobación específica y `git diff --check`. No lances suites o comandos con red innecesariamente.
- Si `server.py` cambia y el servidor local está activo, reinícialo de forma controlada y comprueba que responde en `http://127.0.0.1:4173`.
