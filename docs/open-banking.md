# Open Banking — sincronización directa de cuentas (futuro)

**Estado:** pendiente / no implementado. Documentado aquí para no perder el alcance cuando se decida abordarlo.

## Motivación

Hoy la importación de movimientos bancarios depende de que el usuario suba manualmente un **CSV** o un **PDF** del extracto. Eso funciona, pero es una barrera de uso: muchos usuarios abandonan porque no quieren andar exportando y subiendo ficheros cada cierto tiempo.

La sincronización directa vía open banking eliminaría ese paso: el usuario conecta su banco una vez y la aplicación trae los movimientos automáticamente, con mucho menos fricción y mejor retención.

## Proveedores candidatos

| Proveedor | Nota |
|-----------|------|
| **EnableBanking** | Enfoque europeo/PSD2, tiene entorno sandbox gratuito para probar, buena cobertura de bancos españoles y europeos. |
| **Salt Edge** | Cobertura amplia, de pago, documentación madura. |
| **Plaid** | Muy fuerte en EE. UU./Canadá/UK; en Europa es más limitado. |
| **GoCardless / Truelayer** | Alternativas europeas, más orientadas a pagos pero con lectura de cuentas. |

Recomendación inicial: **EnableBanking** por su enfoque PSD2 europeo y su sandbox para validar sin coste antes de contratar producción.

## Qué implicaría técnicamente

### Backend (`server.py`)
Hoy es un servidor HTTP de la stdlib de Python, sin framework OAuth2. Hacer open banking requeriría añadir:

1. **Endpoints de autorización/OAuth:**
   - `/api/bank/connect` → inicia el flujo de consentimiento con el proveedor (redirect a su página).
   - `/api/bank/callback` → recibe el código de autorización y lo intercambia por tokens de acceso/refresh.
   - `/api/bank/accounts` → lista las cuentas vinculadas del usuario.
   - `/api/bank/sync` → importa movimientos de una cuenta vinculada.

2. **Almacenamiento seguro de tokens:**
   - Tabla nueva en SQLite: `bank_connections(user_id, provider, account_id, access_token_cifrado, refresh_token_cifrado, expires_at, consent_expires_at, created_at)`.
   - Los tokens **nunca en texto plano**. Cifrar con una clave derivada de una variable de entorno (`BANK_TOKEN_ENCRYPTION_KEY`), nunca commiteada.
   - Renovación automática de access token con refresh token antes de que caduque.

3. **Gestión de consentimiento PSD2:**
   - En PSD2 el consentimiento suele caducar a los **90 días**. Hay que avisar al usuario y pedir re-autorización antes de que se corte la sincronización.
   - Manejo de SCA (Strong Customer Authentication): el banco puede pedir confirmación por app/móvil; el flujo debe soportar pausas y reintentos.

### Frontend (`app.js`, `index.html`)
- Flujo "Conectar banco": elegir proveedor, banco, cuenta, aceptar consentimiento.
- Vista de cuentas vinculadas con estado (activa, caducada, error, sincronizando).
- Importación automática de movimientos en segundo plano.
- Deduplicación contra movimientos ya importados por CSV/PDF: comparar fecha, descripción, tipo e importe; conservar multiplicidad (dos operaciones idénticas en la misma fecha no son necesariamente duplicados).
- Indicador visual de último sincronizado y aviso si el consentimiento está próximo a caducar.

### Seguridad y privacidad (no negociable)
- **Nunca commitear claves API, client_id, client_secret ni tokens.** Usar variables de entorno o un fichero `.env` fuera del repo.
- **Nunca devolver tokens al navegador.** El backend los guarda cifrados y solo expone metadatos (nombre del banco, últimos 4 dígitos, saldo, fecha de sincronización).
- Los importes sensibles seguirán usando `data-sensitive` y el modo privacidad existente.
- No almacenar credenciales de banca online del usuario (usuario/contraseña del banco): eso lo gestiona el proveedor de open banking, no Finance Copilot/Folio.

## Flujo propuesto (alto nivel)

1. Usuario pulsa "Conectar banco" en la vista de cuentas.
2. Selecciona proveedor (ej. EnableBanking) y su banco.
3. Se redirige al portal del banco para dar consentimiento (SCA si es necesario).
4. El proveedor devuelve un código al callback del backend.
5. El backend intercambia el código por tokens y los guarda cifrados en SQLite.
6. El backend importa los movimientos de las cuentas vinculadas y los fusiona con el estado local.
7. El frontend muestra las cuentas vinculadas y permite lanzar sincronización manual o programada.

## Deduplicación y reconciliación con CSV/PDF

Los movimientos traídos por open banking no deben borrar los importados por CSV/PDF. Al fusionar:
- Comparar por `(fecha, descripción, tipo, importe)`.
- Conservar la fuente de origen (`openbanking`, `csv`, `pdf`) para trazabilidad.
- Mantener los saldos por cuenta con su fecha; no confundir saldo final con balance histórico de todas las cuentas.

## Riesgos y limitaciones

- Algunos bancos no exponen todas las cuentas o tardan en actualizar movimientos (delay de 1-2 días).
- El consentimiento caducado corta la sincronización; sin re-autorización del usuario no hay movimientos nuevos.
- Los proveedores suelen ser de pago en producción; hay que sopesar el coste frente al valor para los usuarios.
- No es asesoramiento financiero: los datos se muestran tal cual llegan, sin inventar saldos ni ajustes.

## Próximos pasos cuando se decida implementar

1. Elegir proveedor y registrar la aplicación en su entorno sandbox.
2. Añadir variables de entorno para claves API y clave de cifrado de tokens.
3. Crear la tabla `bank_connections` en SQLite y su migración.
4. Implementar endpoints OAuth y de sincronización en `server.py`.
5. Añadir la UI de conexión de cuentas y el estado de sincronización en `app.js` / `index.html`.
6. Añadir pruebas unitarias para deduplicación y cifrado de tokens.
7. Documentar en el README cómo configurar el proveedor y las variables de entorno necesarias.

---

*Este documento es una especificación interna. No contiene claves, credenciales ni datos de usuarios reales.*