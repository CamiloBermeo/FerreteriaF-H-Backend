-- CreateEnum
CREATE TYPE "estado_pedido" AS ENUM ('NEW', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "tipo_responsable" AS ENUM ('ADMINISTRADOR', 'CLIENTE');

-- CreateTable
CREATE TABLE "categorias" (
    "id" SERIAL NOT NULL,
    "nombre" VARCHAR(100) NOT NULL,
    "codigo" VARCHAR(100) NOT NULL,
    "descripcion" VARCHAR(500),
    "activa" BOOLEAN NOT NULL DEFAULT true,
    "fecha_creacion" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fecha_actualizacion" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "categorias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "productos" (
    "id" SERIAL NOT NULL,
    "sku" VARCHAR(80) NOT NULL,
    "codigo" VARCHAR(120) NOT NULL,
    "nombre" VARCHAR(180) NOT NULL,
    "descripcion" TEXT,
    "precio_regular_cop" DECIMAL(14,0) NOT NULL,
    "precio_oferta_cop" DECIMAL(14,0),
    "stock" INTEGER NOT NULL DEFAULT 0,
    "destacado" BOOLEAN NOT NULL DEFAULT false,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "imagen_url" VARCHAR(2048),
    "categoria_id" INTEGER NOT NULL,
    "fecha_creacion" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fecha_actualizacion" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "productos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "administradores" (
    "id" SERIAL NOT NULL,
    "nombre" VARCHAR(160) NOT NULL,
    "correo" VARCHAR(254) NOT NULL,
    "telefono" VARCHAR(32),
    "hash_contrasena" VARCHAR(255) NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "fecha_creacion" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fecha_actualizacion" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "administradores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clientes" (
    "id" SERIAL NOT NULL,
    "nombre" VARCHAR(160) NOT NULL,
    "correo" VARCHAR(254) NOT NULL,
    "telefono" VARCHAR(32) NOT NULL,
    "hash_contrasena" VARCHAR(255) NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "fecha_creacion" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fecha_actualizacion" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "clientes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pedidos" (
    "id" SERIAL NOT NULL,
    "numero" VARCHAR(40) NOT NULL,
    "cliente_id" INTEGER NOT NULL,
    "estado" "estado_pedido" NOT NULL DEFAULT 'NEW',
    "subtotal_cop" DECIMAL(14,0) NOT NULL,
    "descuento_total_cop" DECIMAL(14,0) NOT NULL DEFAULT 0,
    "total_cop" DECIMAL(14,0) NOT NULL,
    "nombre_cliente" VARCHAR(160) NOT NULL,
    "correo_cliente" VARCHAR(254) NOT NULL,
    "telefono_cliente" VARCHAR(32) NOT NULL,
    "nombre_entrega" VARCHAR(160) NOT NULL,
    "telefono_entrega" VARCHAR(32) NOT NULL,
    "direccion_entrega" VARCHAR(300) NOT NULL,
    "ciudad_entrega" VARCHAR(120) NOT NULL,
    "notas_entrega" VARCHAR(500),
    "fecha_creacion" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fecha_actualizacion" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pedidos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lineas_pedido" (
    "id" SERIAL NOT NULL,
    "pedido_id" INTEGER NOT NULL,
    "producto_id" INTEGER NOT NULL,
    "nombre_producto_snapshot" VARCHAR(180) NOT NULL,
    "sku_producto_snapshot" VARCHAR(80) NOT NULL,
    "cantidad" INTEGER NOT NULL,
    "precio_regular_snapshot_cop" DECIMAL(14,0) NOT NULL,
    "precio_unitario_cop" DECIMAL(14,0) NOT NULL,
    "descuento_linea_cop" DECIMAL(14,0) NOT NULL DEFAULT 0,
    "total_linea_cop" DECIMAL(14,0) NOT NULL,
    "fecha_creacion" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lineas_pedido_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "historial_pedidos" (
    "id" SERIAL NOT NULL,
    "pedido_id" INTEGER NOT NULL,
    "estado_anterior" "estado_pedido",
    "estado_nuevo" "estado_pedido" NOT NULL,
    "tipo_responsable" "tipo_responsable" NOT NULL,
    "responsable_administrador_id" INTEGER,
    "responsable_cliente_id" INTEGER,
    "nota" VARCHAR(500),
    "fecha_cambio" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "historial_pedidos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "configuracion" (
    "id" SERIAL NOT NULL,
    "clave" VARCHAR(40) NOT NULL DEFAULT 'global',
    "moneda" VARCHAR(3) NOT NULL DEFAULT 'COP',
    "umbral_stock_bajo" INTEGER NOT NULL DEFAULT 5,
    "alertas_stock_habilitadas" BOOLEAN NOT NULL DEFAULT true,
    "descuento_minimo_insignia" INTEGER NOT NULL DEFAULT 2,
    "nombre_tienda" VARCHAR(120) NOT NULL DEFAULT 'FERRO',
    "correo_contacto" VARCHAR(254),
    "dias_entrega" INTEGER NOT NULL DEFAULT 3,
    "notificar_pedidos_nuevos" BOOLEAN NOT NULL DEFAULT true,
    "notificar_pedidos_cancelados" BOOLEAN NOT NULL DEFAULT true,
    "notificar_stock_bajo" BOOLEAN NOT NULL DEFAULT true,
    "fecha_creacion" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fecha_actualizacion" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "configuracion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "categorias_codigo_key" ON "categorias"("codigo");

-- CreateIndex
CREATE INDEX "categoria_activa_nombre_idx" ON "categorias"("activa", "nombre");

-- CreateIndex
CREATE UNIQUE INDEX "productos_sku_key" ON "productos"("sku");

-- CreateIndex
CREATE UNIQUE INDEX "productos_codigo_key" ON "productos"("codigo");

-- CreateIndex
CREATE INDEX "producto_activo_categoria_nombre_idx" ON "productos"("activo", "categoria_id", "nombre");

-- CreateIndex
CREATE INDEX "producto_activo_destacado_actualizacion_idx" ON "productos"("activo", "destacado", "fecha_actualizacion");

-- CreateIndex
CREATE UNIQUE INDEX "administradores_correo_key" ON "administradores"("correo");

-- CreateIndex
CREATE UNIQUE INDEX "clientes_correo_key" ON "clientes"("correo");

-- CreateIndex
CREATE UNIQUE INDEX "pedidos_numero_key" ON "pedidos"("numero");

-- CreateIndex
CREATE INDEX "pedido_cliente_fecha_idx" ON "pedidos"("cliente_id", "fecha_creacion");

-- CreateIndex
CREATE INDEX "pedido_estado_fecha_idx" ON "pedidos"("estado", "fecha_creacion");

-- CreateIndex
CREATE INDEX "linea_pedido_pedido_idx" ON "lineas_pedido"("pedido_id");

-- CreateIndex
CREATE INDEX "linea_pedido_producto_idx" ON "lineas_pedido"("producto_id");

-- CreateIndex
CREATE INDEX "historial_pedido_fecha_idx" ON "historial_pedidos"("pedido_id", "fecha_cambio");

-- CreateIndex
CREATE UNIQUE INDEX "configuracion_clave_key" ON "configuracion"("clave");

-- AddForeignKey
ALTER TABLE "productos" ADD CONSTRAINT "productos_categoria_id_fkey" FOREIGN KEY ("categoria_id") REFERENCES "categorias"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pedidos" ADD CONSTRAINT "pedidos_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "clientes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lineas_pedido" ADD CONSTRAINT "lineas_pedido_pedido_id_fkey" FOREIGN KEY ("pedido_id") REFERENCES "pedidos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lineas_pedido" ADD CONSTRAINT "lineas_pedido_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "productos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "historial_pedidos" ADD CONSTRAINT "historial_pedidos_pedido_id_fkey" FOREIGN KEY ("pedido_id") REFERENCES "pedidos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "historial_pedidos" ADD CONSTRAINT "historial_pedidos_responsable_administrador_id_fkey" FOREIGN KEY ("responsable_administrador_id") REFERENCES "administradores"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "historial_pedidos" ADD CONSTRAINT "historial_pedidos_responsable_cliente_id_fkey" FOREIGN KEY ("responsable_cliente_id") REFERENCES "clientes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
