# Publicación en tiendas de aplicaciones (Play Store y App Store)

Folio es una aplicación PWA (Progressive Web App) lista para empaquetar y publicar en ambas tiendas. Esta guía explica qué necesitas, qué archivos crear y cómo subirla.

---

## 1. Arquitectura recomendada

| Tienda | Método | Tecnología |
|--------|--------|------------|
| **Google Play Store** | TWA (Trusted Web Activity) | PWA envuelta como app nativa Android |
| **Apple App Store** | PWA nativa / WebClip | Safari + apple-app-site-association |

No necesitas reescribir la app en Swift/Kotlin. La lógica ya está en `index.html`, `app.js` y `styles.css`. El servidor (`server.py`) debe desplegarse en HTTPS para funcionar como backend de la app.

---

## 2. Assets gráficos necesarios

Como no se pudieron generar imágenes automáticamente, debes crear estos archivos tú mismo (o con un diseñador) y colocarlos en la raíz del proyecto:

### Icono de la app (obligatorio)
| Archivo | Tamaño | Uso |
|---------|--------|-----|
| `icon-48.png` | 48×48 px | Manifiesto PWA |
| `icon-72.png` | 72×72 px | Manifiesto PWA |
| `icon-96.png` | 96×96 px | Manifiesto PWA |
| `icon-144.png` | 144×144 px | Manifiesto PWA |
| `icon-192.png` | 192×192 px | Manifiesto PWA + atajos |
| `icon-512.png` | 512×512 px | Manifiesto PWA + Play Store |
| `icon.svg` | Vector | Ya existe, favicon y apple-touch-icon |

**Diseño sugerido:** Letra "F" blanca sobre fondo verde oscuro `#18241f`, estilo flat, sin sombras ni gradientes.

### Capturas de pantalla (obligatorio para tiendas)
| Archivo | Tamaño | Dispositivo |
|---------|--------|-------------|
| `screenshot-mobile-1.png` | 390×844 px | iPhone / Android estrecho |
| `screenshot-mobile-2.png` | 390×844 px | iPhone / Android estrecho |
| `screenshot-tablet-1.png` | 834×1194 px | iPad / Android tablet |

**Contenido sugerido:**
1. Vista general: resumen de patrimonio, liquidez y gráficos
2. Detalle de activo: cotización, gráfico histórico, botón noticias
3. Tablet: vista general con distribución y posiciones

### Para Play Store (Google)
- Icono adaptativo: 512×512 px (fondo + capa frontal separada)
- Banner gráfico: 1024×500 px
- Vídeo promocional (opcional): YouTube

### Para App Store (Apple)
- Icono: 1024×1024 px (sin transparencia, para la tienda)
- Capturas iPhone 6.7": 1290×2796 px
- Capturas iPad: 2048×2732 px
- App Preview (opcional): vídeo de 15-30 segundos

---

## 3. Google Play Store — TWA (Trusted Web Activity)

### 3.1. Crear `package.json`

Crea este archivo en la raíz del proyecto:

```json
{
  "name": "folio",
  "version": "1.0.0",
  "description": "Folio · Tu cartera en claro",
  "scripts": {
    "build": "echo 'PWA ready'",
    "android": "bubblewrap build --manifest https://TU_DOMINIO.com/manifest.webmanifest"
  }
}
```

### 3.2. Instalar Bubblewrap (herramienta oficial de Google para TWA)

```bash
npm install -g @bubblewrap/cli
```

### 3.3. Generar el proyecto Android

```bash
bubblewrap init --manifest https://TU_DOMINIO.com/manifest.webmanifest
bubblewrap build
```

Esto genera un `.aab` (Android App Bundle) listo para subir a Play Console.

### 3.4. Requisitos para Play Store

- Dominio verificado (el manifiesto debe servirse desde HTTPS)
- `assetlinks.json` en `https://TU_DOMINIO.com/.well-known/assetlinks.json`
- Política de privacidad accesible desde la app
- Declara que no vendes datos financieros de usuarios

### 3.5. Crear `assetlinks.json`

En tu servidor, ruta `/.well-known/assetlinks.json`:

```json
[{
  "relation": ["delegate_permission/common.handle_all_urls"],
  "target": {
    "namespace": "android_app",
    "package_name": "com.folio.app",
    "sha256_cert_fingerprints": ["TU_HUELLA_SHA256"]
  }
}]
```

La huella SHA-256 la obtienes al firmar el `.aab` con tu keystore.

---

## 4. Apple App Store — PWA nativa

### 4.1. Requisitos

- Dominio con HTTPS obligatorio
- `manifest.webmanifest` servido correctamente
- `apple-app-site-association` en `/.well-known/` (para Universal Links, opcional)
- Política de privacidad y términos de uso

### 4.2. Proceso de publicación

Apple no acepta PWA "envasadas" directamente en la App Store desde 2020+. Tienes dos opciones:

**Opción A: App nativa ligera (WKWebView)**
- Envuelve el PWA en un contenedor nativo de iOS usando WKWebView
- Código Swift mínimo (~50 líneas)
- Requiere cuenta de desarrollador Apple ($99/año)

**Opción B: Distribución como PWA web**
- Los usuarios instalan desde Safari: "Compartir" → "En la pantalla de inicio"
- No aparece en la App Store, pero funciona como app instalable
- Gratis, sin cuenta de desarrollador

### 4.3. Si eliges WKWebView, estructura Swift mínima

```swift
import UIKit
import WebKit

class ViewController: UIViewController {
    var webView: WKWebView!
    
    override func loadView() {
        webView = WKWebView()
        webView.navigationDelegate = self
        view = webView
        
        let url = URL(string: "https://TU_DOMINIO.com/")!
        webView.load(URLRequest(url: url))
    }
}
```

---

## 5. Backend para producción

El `server.py` actual es de desarrollo. Antes de publicar, debes:

1. **Desplegar detrás de HTTPS** (Nginx, Caddy, o servicio cloud)
2. **Configurar `FINANCE_COOKIE_SECURE=1`** para cookies seguras
3. **Migrar de SQLite a PostgreSQL** si esperas más de un usuario concurrente
4. **Configurar copias de seguridad automáticas** de la base de datos
5. **Agregar rate limiting y protección contra fuerza bruta** en autenticación

---

## 6. Checklist antes de publicar

### Play Store
- [ ] Dominio con HTTPS válido
- [ ] `manifest.webmanifest` accesible y válido
- [ ] `assetlinks.json` configurado con huella SHA-256
- [ ] Icono adaptativo 512×512
- [ ] Capturas 390×844 (mínimo 2, máximo 8)
- [ ] Banner gráfico 1024×500
- [ ] Política de privacidad pública
- [ ] `.aab` firmado y subido a Play Console

### App Store
- [ ] Dominio con HTTPS válido
- [ ] Icono 1024×1024 (sin transparencia)
- [ ] Capturas iPhone y iPad
- [ ] Política de privacidad pública
- [ ] App nativa WKWebView (si publicas en tienda)
- [ ] Cuenta de desarrollador Apple ($99/año)

---

## 7. Estructura final del proyecto para entrega

```
folio/
├── index.html              # App PWA (ya lista)
├── styles.css              # Estilos con adaptación móvil (ya listo)
├── app.js                  # Lógica de la app (ya lista)
├── server.py               # Backend (necesita HTTPS para producción)
├── manifest.webmanifest    # Manifiesto PWA (actualizado)
├── sw.js                   # Service Worker (ya existe)
├── icon.svg                # Icono base (ya existe)
├── icon-48.png             # Crear (PWA)
├── icon-72.png             # Crear (PWA)
├── icon-96.png             # Crear (PWA)
├── icon-144.png            # Crear (PWA)
├── icon-192.png            # Crear (PWA)
├── icon-512.png            # Crear (PWA + Play Store)
├── screenshot-mobile-1.png # Crear (tiendas)
├── screenshot-mobile-2.png # Crear (tiendas)
├── screenshot-tablet-1.png # Crear (tablet)
├── package.json            # Crear (para TWA)
├── assetlinks.json         # Crear (servir en /.well-known/)
├── STORES.md               # Este documento
└── README.md               # Documentación de usuario (actualizar)
```

---

## 8. Pasos siguientes inmediatos

1. Crear los archivos de imagen (iconos y capturas) usando el diseño base de `icon.svg`
2. Desplegar `server.py` en un servidor con HTTPS (ej. Railway, Render, VPS con Caddy/Nginx)
3. Para Play Store: instalar Bubblewrap y generar el `.aab`
4. Para App Store: decidir entre PWA web o WKWebView nativo
5. Actualizar `README.md` con instrucciones de instalación desde tiendas

¿Quieres que te ayude a redactar la política de privacidad, el `package.json` para TWA, o alguna otra pieza específica?