# Modelo de datos FERRO

Este documento describe el modelo relacional PostgreSQL definido en
`backend/prisma/schema.prisma`. La migración inicial se generó con Prisma y se
aplicó en la base local `ferreteria_db`; está versionada en
`backend/prisma/migrations/20261222193558_init/migration.sql`. La migración
aditiva `20261226000000_pagos_sesiones` (pagos, comprobante, idempotencia,
dirección del cliente, sesiones de refresco y auditoría de pagos) se generó con
`prisma migrate diff` y se aplicó con `prisma migrate deploy`. No se escribió
SQL de migración manualmente. El esquema Prisma es la fuente de verdad para
nombres, tipos, relaciones e índices.

## Diagrama entidad-relación

```mermaid
erDiagram
    CATEGORIAS ||--o{ PRODUCTOS : clasifica
    CLIENTES ||--o{ PEDIDOS : realiza
    PEDIDOS ||--o{ LINEAS_PEDIDO : contiene
    PRODUCTOS ||--o{ LINEAS_PEDIDO : referencia
    PEDIDOS ||--o{ HISTORIAL_PEDIDOS : registra
    ADMINISTRADORES o|--o{ HISTORIAL_PEDIDOS : actua
    CLIENTES o|--o{ HISTORIAL_PEDIDOS : actua
    PEDIDOS ||--o{ AUDITORIA_PAGOS : audita
    ADMINISTRADORES o|--o{ AUDITORIA_PAGOS : decide
    CLIENTES o|--o{ AUDITORIA_PAGOS : cancela
    ADMINISTRADORES o|--o{ SESIONES_REFRESCO : mantiene
    CLIENTES o|--o{ SESIONES_REFRESCO : mantiene

    CATEGORIAS {
        int id PK
        string codigo UK
        string nombre
        boolean activa
    }
    PRODUCTOS {
        int id PK
        string sku UK
        string codigo UK
        int categoria_id FK
        decimal precio_regular_cop
        decimal precio_oferta_cop
        int stock
        boolean activo
    }
    ADMINISTRADORES {
        int id PK
        string correo UK
        string hash_contrasena
        boolean activo
    }
    CLIENTES {
        int id PK
        string correo UK
        string direccion
        string ciudad
        string hash_contrasena
        boolean activo
    }
    PEDIDOS {
        int id PK
        string numero UK
        int cliente_id FK
        string estado
        decimal subtotal_cop
        decimal descuento_total_cop
        decimal total_cop
        string nombre_cliente_snapshot
        string correo_cliente_snapshot
        string telefono_cliente_snapshot
        string nombre_entrega
        string telefono_entrega
        string direccion_entrega
        string ciudad_entrega
        string notas_entrega
        string metodo_pago
        string estado_pago
        string ruta_comprobante
        uuid clave_idempotencia
    }
    AUDITORIA_PAGOS {
        int id PK
        int pedido_id FK
        string accion
        string tipo_responsable
        int responsable_administrador_id FK
        int responsable_cliente_id FK
        string motivo
        string estado_pago_anterior
        string estado_pago_nuevo
        timestamptz fecha_registro
    }
    SESIONES_REFRESCO {
        int id PK
        string rol
        int administrador_id FK
        int cliente_id FK
        uuid familia
        string hash_token UK
        timestamptz fecha_expiracion
        timestamptz fecha_reemplazo
        timestamptz fecha_revocacion
    }
    LINEAS_PEDIDO {
        int id PK
        int pedido_id FK
        int producto_id FK
        string nombre_producto_snapshot
        string sku_producto_snapshot
        int cantidad
        decimal precio_regular_snapshot_cop
        decimal precio_unitario_cop
        decimal descuento_linea_cop
        decimal total_linea_cop
    }
    HISTORIAL_PEDIDOS {
        int id PK
        int pedido_id FK
        int responsable_administrador_id FK
        int responsable_cliente_id FK
        string estado_anterior
        string estado_nuevo
        timestamptz fecha
    }
    CONFIGURACION {
        int id PK
        string clave UK
        int umbral_stock_bajo
        int descuento_minimo_insignia
    }
```

Los identificadores primarios son enteros autoincrementables. Los modelos y
columnas usan términos en español; las tablas se nombran en `snake_case`. Las
relaciones de categoría, cliente, pedido y producto impiden borrar físicamente
registros referenciados (`RESTRICT`), conservando el catálogo y los snapshots
históricos. El retiro de productos se realiza con `activo = false`. Si se borra
una cuenta referida como responsable histórico, su FK se pone en `NULL` y el
evento permanece.

## DDL relacional documentado

La tabla enumera los tipos PostgreSQL esperados por Prisma. Es una referencia
del esquema, no un archivo SQL para ejecutar ni reemplaza la migración generada
por `prisma migrate dev`.

| Tabla | Columnas y tipos principales | Restricciones e índices |
|---|---|---|
| `categorias` | `id SERIAL`; `nombre VARCHAR(100)`; `codigo VARCHAR(100)`; `descripcion VARCHAR(500)` nullable; `activa BOOLEAN`; fechas `TIMESTAMPTZ(3)` | PK `id`; `UNIQUE(codigo)`; índice `(activa, nombre)` |
| `productos` | `id SERIAL`; `sku VARCHAR(80)`; `codigo VARCHAR(120)`; `nombre VARCHAR(180)`; `precio_regular_cop NUMERIC(14,0)`; `precio_oferta_cop NUMERIC(14,0)` nullable; `stock INTEGER`; `categoria_id INTEGER` | PK `id`; `UNIQUE(sku)` y `UNIQUE(codigo)`; FK a `categorias(id)` con `ON DELETE RESTRICT`; índices `(activo, categoria_id, nombre)` y `(activo, destacado, fecha_actualizacion)` |
| `administradores` | `id SERIAL`; `nombre VARCHAR(160)`; `correo VARCHAR(254)`; `telefono VARCHAR(32)` nullable; `hash_contrasena VARCHAR(255)`; `activo BOOLEAN`; fechas `TIMESTAMPTZ(3)` | PK `id`; `UNIQUE(correo)` |
| `clientes` | `id SERIAL`; `nombre VARCHAR(160)`; `correo VARCHAR(254)`; `telefono VARCHAR(32)`; `direccion VARCHAR(300)` nullable; `ciudad VARCHAR(120)` nullable; `hash_contrasena VARCHAR(255)`; `activo BOOLEAN`; fechas `TIMESTAMPTZ(3)` | PK `id`; `UNIQUE(correo)` |
| `pedidos` | `id SERIAL`; `numero VARCHAR(40)`; `cliente_id INTEGER`; `estado estado_pedido`; `subtotal_cop`, `descuento_total_cop`, `total_cop NUMERIC(14,0)`; snapshots `nombre_cliente VARCHAR(160)`, `correo_cliente VARCHAR(254)`, `telefono_cliente VARCHAR(32)`; `nombre_entrega VARCHAR(160)`, `telefono_entrega VARCHAR(32)`, `direccion_entrega VARCHAR(300)`, `ciudad_entrega VARCHAR(120)`, `notas_entrega VARCHAR(500)` nullable; `metodo_pago metodo_pago` (por defecto `CASH_ON_DELIVERY`); `estado_pago estado_pago` (por defecto `NOT_REQUIRED`); `ruta_comprobante VARCHAR(255)` y `clave_idempotencia UUID` nullable; fechas `TIMESTAMPTZ(3)` | PK `id`; `UNIQUE(numero)`; `UNIQUE(cliente_id, clave_idempotencia)`; índice `(estado_pago, fecha_creacion)`; FK a `clientes(id)` con `ON DELETE RESTRICT`; índices `(cliente_id, fecha_creacion)` y `(estado, fecha_creacion)` |
| `lineas_pedido` | `id SERIAL`; `pedido_id`, `producto_id INTEGER`; snapshots `nombre_producto_snapshot VARCHAR(180)` y `sku_producto_snapshot VARCHAR(80)`; `cantidad INTEGER`; `precio_regular_snapshot_cop`, `precio_unitario_cop`, `descuento_linea_cop`, `total_linea_cop NUMERIC(14,0)` | PK `id`; FKs a `pedidos(id)` y `productos(id)`, ambas `ON DELETE RESTRICT`; índices por cada FK |
| `historial_pedidos` | `id SERIAL`; `pedido_id INTEGER`; estados enum nullable/no-null; `tipo_responsable tipo_responsable`; FKs de administrador/cliente nullable; nota; fecha `TIMESTAMPTZ(3)` | PK `id`; FK a pedido `ON DELETE RESTRICT`; FKs opcionales a responsables `ON DELETE SET NULL`; índice `(pedido_id, fecha)` |
| `auditoria_pagos` | `id SERIAL`; `pedido_id INTEGER`; `accion accion_pago`; `tipo_responsable tipo_responsable`; FKs de administrador/cliente nullable; `motivo VARCHAR(500)` nullable; `estado_pago_anterior`, `estado_pago_nuevo estado_pago`; `fecha_registro TIMESTAMPTZ(3)` | PK `id`; FKs a pedido y responsables `ON DELETE RESTRICT`; índice `(pedido_id, fecha_registro)` |
| `sesiones_refresco` | `id SERIAL`; `rol tipo_responsable`; `administrador_id`, `cliente_id INTEGER` nullable; `familia UUID`; `hash_token VARCHAR(64)`; `fecha_expiracion TIMESTAMPTZ(3)`; `fecha_reemplazo`, `fecha_revocacion` nullable; `fecha_creacion` | PK `id`; `UNIQUE(hash_token)`; FKs a cuentas `ON DELETE CASCADE`; índices `(familia)`, `(administrador_id)`, `(cliente_id)` |
| `configuracion` | `id SERIAL`; `clave VARCHAR(40)`; umbrales y banderas; nombre y contacto de tienda; fecha `TIMESTAMPTZ(3)` | PK `id`; `UNIQUE(clave)`; la fila global usa `clave = 'global'` |

Los estados almacenados son `NEW`, `IN_TRANSIT`, `DELIVERED` y `CANCELLED`.
`NUMERIC(14,0)` conserva montos enteros de pesos colombianos sin precisión de
punto flotante; el límite superior de cada importe es `99.999.999.999.999` COP.
Cada pedido conserva el nombre, correo y teléfono del cliente en el momento de
la compra, además de nombre/teléfono del destinatario, dirección, ciudad y
notas de entrega. Cada línea conserva snapshots del nombre y SKU del producto,
su precio regular de referencia, el precio unitario aplicado, el descuento
total de esa línea y su total. Las FK a cliente y producto permanecen para
relacionar el pedido con las entidades vigentes, pero no sustituyen estos
snapshots históricos.

Prisma expresa aquí las claves primarias, unicidad, relaciones e índices
declarativos. La validación de montos/stock no negativos, precio promocional
menor al precio de lista, totales consistentes y exclusividad entre los dos
responsables opcionales del historial debe realizarse en la capa de dominio.
Antes de afirmar que esas reglas están protegidas también por `CHECK` en
PostgreSQL, se debe confirmar soporte del Prisma CLI elegido; esta entrega no
agrega SQL manual a la migración.

## Pagos y sesiones

- Métodos: `CASH_ON_DELIVERY` y `BANK_TRANSFER`. Estados de pago:
  `NOT_REQUIRED`, `PENDING_REVIEW`, `APPROVED`, `REJECTED`. Los pedidos
  anteriores quedaron como contra entrega / `NOT_REQUIRED`.
- `ruta_comprobante` referencia el archivo en almacenamiento privado; la base
  no guarda la imagen ni datos bancarios del cliente.
- El motivo de rechazo se lee de `auditoria_pagos` (acción `REJECT`). La
  auditoría es de solo inserción por convención de la capa de aplicación.
- `sesiones_refresco` guarda solo el hash SHA-256 (hexadecimal) del token.
  Los tokens de una misma sesión comparten `familia`; `fecha_reemplazo` marca
  la rotación (permite el margen de concurrencia) y `fecha_revocacion` la
  revocación.
- El dominio debe garantizar que auditoría y sesiones tengan exactamente un
  responsable/cuenta, coherente con `tipo_responsable` o `rol` (sin `CHECK`).

## Seed y manejo de datos

- Categorías y productos de muestra corresponden al catálogo de demostración
  existente en la tienda. `codigo`/`sku` son claves naturales estables y el seed
  usa `upsert` sin sobrescribir productos o categorías existentes.
- La configuración global se crea de manera idempotente.
- El administrador inicial se crea/actualiza únicamente cuando se entregan
  `ADMIN_INICIAL_CORREO`, `ADMIN_INICIAL_NOMBRE` y
  `ADMIN_INICIAL_HASH_ARGON2ID`. El hash debe ser Argon2id y se persiste tal
  cual; nunca se acepta ni se guarda una contraseña en texto plano. El teléfono
  es opcional. Si el bootstrap está parcialmente configurado, el seed falla.
- Los pedidos de demostración no se crean salvo que
  `SEED_PEDIDOS_DEMO=true` y el entorno sea `APP_ACTIV=dev` o `NODE_ENV=test`.
  La combinación con `APP_ACTIV=prod` o `NODE_ENV=production` se rechaza y la
  transacción revierte también los upserts anteriores del seed. Requiere que
  exista el cliente indicado por `SEED_CLIENTE_DEMO_CORREO`; no crea
  credenciales de cliente. Crea un pedido por cada estado (`NEW`,
  `IN_TRANSIT`, `DELIVERED`, `CANCELLED`), con numeración determinista e
  historial de transiciones. La comprobación de esos números únicos hace que
  repetir el seed no duplique los pedidos. Estos pedidos de muestra no
  descuentan ni reponen inventario.
- La base URL, los hashes y los valores de entorno son responsabilidad de la
  configuración segura del proceso; no se incluyen valores de credenciales en
  este documento.

## Índices y consultas esperadas

- Listado del catálogo por actividad/categoría y orden de nombre:
  `productos(activo, categoria_id, nombre)`.
- Selección de productos destacados activos, con fecha de actualización:
  `productos(activo, destacado, fecha_actualizacion)`.
- Listado de pedidos de un cliente y listado administrativo por estado, ambos
  ordenables por fecha: índices compuestos en `pedidos`.
- Acceso a líneas por pedido/producto e historial cronológico por pedido:
  índices de FK y `historial_pedidos(pedido_id, fecha)`.
- SKU, códigos naturales, correo, número de pedido y clave de configuración son
  únicos y permiten búsquedas por igualdad sin índices duplicados.
