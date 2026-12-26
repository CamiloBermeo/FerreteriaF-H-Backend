# Backend FERRO

Servicio independiente en TypeScript sobre Node.js con arquitectura limpia por features (`dto -> controller -> useCase -> repository interface -> Prisma/PostgreSQL`). El transporte HTTP usa el adaptador integrado de Node (`node:http`); los casos de uso y repositorios no dependen del adaptador HTTP. La composición de dependencias ocurre una sola vez en `src/application/app.ts` al iniciar `src/server.ts`.

El contrato HTTP completo está documentado en [docs/openapi.yaml](docs/openapi.yaml) y el modelo de datos en [docs/data-model.md](docs/data-model.md).

## Requisitos

- Node.js 22 o superior y npm.
- PostgreSQL 16 (local o vía Docker Compose).

## Configuración de ambientes

1. Copia `.env.example` como `.env.development`.
2. Reemplaza localmente los valores marcados `CAMBIAR_LOCALMENTE`. Nunca versiones `.env.development` ni `.env.production`.
3. Define `APP_ACTIV=dev` (desarrollo) o `APP_ACTIV=prod` (producción) en el proceso. En PowerShell:

   ```powershell
   $env:APP_ACTIV = "dev"
   ```

   Variables requeridas: `HOST`, `PORT`, `DATABASE_URL`, `JWT_SECRET` (mínimo 32 bytes) y `CORS_ORIGINS` (orígenes HTTP(S) separados por comas, sin `*`). En producción las variables pueden inyectarse directamente desde el entorno de despliegue sin archivo `.env.production`.
4. Instala dependencias y compila:

   ```sh
   npm install
   npm run db:generate
   npm run build
   ```

`RUTA_COMPROBANTES` (opcional, por defecto `./comprobantes`) es el directorio privado de las fotos de transferencia. Debe ser persistente, incluirse en las copias de seguridad y no publicarse como contenido estático.

## Sesiones

El acceso (`ferro_session`) dura 15 minutos y se renueva con `POST /api/auth/refresh` usando `ferro_refresh` (30 días, rotado en cada uso). Cerrar sesión o cambiar la contraseña revoca los tokens de refresco; un acceso ya emitido sigue siendo válido hasta vencer.

## PostgreSQL y Docker

Desde `backend/`, con `.env.development` configurado:

```sh
docker compose --env-file .env.development up -d postgres
docker compose --env-file .env.development ps
```

Para detener conservando los datos:

```sh
docker compose --env-file .env.development down
```

Para empaquetar el backend:

```sh
docker build -t ferro-backend .
```

Monta un volumen para los comprobantes al ejecutar el contenedor: `-v ferro_comprobantes:/app/comprobantes`.

La imagen no incluye archivos `.env` ni secretos; debes inyectar `APP_ACTIV`, `HOST`, `PORT`, `DATABASE_URL`, `JWT_SECRET` y `CORS_ORIGINS` al ejecutar el contenedor.

## Migraciones y seed

```sh
npm run db:deploy   # Producción / entornos compartidos (no crea migraciones)
npm run db:migrate  # Solo desarrollo
npm run db:seed     # Idempotente: categorías, catálogo y configuración global
```

El seed opcional de administrador inicial requiere `ADMIN_INICIAL_CORREO`, `ADMIN_INICIAL_NOMBRE` y `ADMIN_INICIAL_HASH_ARGON2ID`. Los pedidos de demostración solo se permiten cuando `SEED_PEDIDOS_DEMO=true`, `SEED_CLIENTE_DEMO_CORREO` existe y el ambiente es `dev` o `test`; en `prod` el seed rechaza pedidos demo.

## Endpoints principales

- **Salud:** `GET /health`
- **Identidad y sesión:** `GET /api/auth/csrf`, `GET /api/auth/session`, `POST /api/auth/login` (solo admin, sin registro público), `POST /api/auth/customer/register`, `POST /api/auth/customer/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `GET|PUT /api/customer/profile`
- **Catálogo:** `GET /api/categories`, `GET /api/products`, `GET /api/products/featured-offers`, `POST /api/products`, `PUT /api/products/:id`, `DELETE /api/products/:id` (retiro lógico)
- **Pedidos:** `POST /api/orders` (cliente; cálculo en servidor y descuento atómico de stock), `GET /api/orders`, `GET /api/orders/:id` (cliente solo propios; 404 para pedidos ajenos), `PATCH /api/orders/:id/status` (admin; `NEW -> IN_TRANSIT|CANCELLED`, `IN_TRANSIT -> DELIVERED`, reposición única al cancelar `NEW`)
- **Pagos:** `GET /api/orders/:id/payment-proof` y `POST /api/orders/:id/payment-decision` (solo admin)
- **Operaciones admin:** `GET|PUT /api/admin/profile`, `PATCH /api/admin/profile/password`, `GET|PUT /api/admin/settings`, `GET /api/admin/dashboard?range=7d|30d|1y` (valor de pedidos no cancelados; no representa pagos cobrados)

Todas las operaciones mutables (`POST`, `PUT`, `PATCH`, `DELETE`) exigen el encabezado `x-csrf-token` coincidiendo con la cookie `ferro_csrf` emitida por `GET /api/auth/csrf`.

## Pruebas y cobertura

```sh
npm test
npx c8 --reporter=text npm test
```

## Rollback

Las migraciones Prisma son aditivas y no se revierten automáticamente al desplegar. Para revertir una liberación, vuelve a la versión previa del frontend/backend conservando el esquema compatible y restaura copia de base de datos solo ante corrupción confirmada.
