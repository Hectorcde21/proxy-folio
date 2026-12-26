# Folio · Tu cartera en claro

## Ejecutar en local

1. Instala Python 3.9 o posterior.
2. Desde esta carpeta, ejecuta `python server.py` (no uses la extensión Live Server: sirve la web, pero no la API de cuentas).
3. Abre `http://127.0.0.1:4173` y crea una cuenta.

Puedes instalar Folio como PWA desde el navegador (`manifest.webmanifest` + `sw.js`): navegación inferior, tablas adaptadas a tarjetas y acceso rápido desde la pantalla de inicio. La vista «Noticias» muestra titulares públicos (RSS) de los activos que sigues, con caché de 30 minutos en el servidor; el uso comercial de fuentes de noticias y cotizaciones requiere contratar proveedores con licencia.

La base de datos se guarda en `%LOCALAPPDATA%\FinanceCopilot\finance_copilot.sqlite3` en Windows. Las cuentas tienen una cartera principal privada. La primera cuenta recibe los datos existentes de la base local; si la base no contiene una cartera, también puede importar los datos antiguos guardados en ese navegador. Las cuentas posteriores empiezan con una cartera vacía.

Las contraseñas deben tener al menos 8 caracteres y se guardan usando scrypt, no como texto. Las sesiones usan cookies `HttpOnly` y `SameSite=Strict`, y las escrituras de cartera requieren un token CSRF. Cerrar sesión elimina los datos de cartera de la interfaz y del estado en memoria.

## Estado de despliegue

La autenticación y el aislamiento de datos permiten probar varias cuentas en una instancia local. El servidor actual sigue usando SQLite y el servidor HTTP integrado de Python; no se debe exponer directamente a Internet ni considerarse todavía un servicio de producción. No hay recuperación de contraseña, verificación de correo ni autenticación multifactor. El límite de intentos reside en memoria y no comparte estado entre procesos.

Antes de ofrecerlo públicamente, hace falta desplegarlo detrás de un proxy HTTPS, configurar `FINANCE_COOKIE_SECURE=1`, establecer copias de seguridad y recuperación de cuenta, y migrar a PostgreSQL si se requiere concurrencia o más de una instancia. La capa de datos separa cuentas, carteras, posiciones, operaciones, eventos de inversión e importaciones para facilitar esa evolución.
