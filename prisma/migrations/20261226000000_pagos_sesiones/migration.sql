-- CreateEnum
CREATE TYPE "metodo_pago" AS ENUM ('CASH_ON_DELIVERY', 'BANK_TRANSFER');

-- CreateEnum
CREATE TYPE "estado_pago" AS ENUM ('NOT_REQUIRED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "accion_pago" AS ENUM ('APPROVE', 'REJECT', 'CANCEL');

-- AlterTable
ALTER TABLE "clientes" ADD COLUMN     "ciudad" VARCHAR(120),
ADD COLUMN     "direccion" VARCHAR(300);

-- AlterTable
ALTER TABLE "pedidos" ADD COLUMN     "clave_idempotencia" UUID,
ADD COLUMN     "estado_pago" "estado_pago" NOT NULL DEFAULT 'NOT_REQUIRED',
ADD COLUMN     "metodo_pago" "metodo_pago" NOT NULL DEFAULT 'CASH_ON_DELIVERY',
ADD COLUMN     "ruta_comprobante" VARCHAR(255);

-- CreateTable
CREATE TABLE "auditoria_pagos" (
    "id" SERIAL NOT NULL,
    "pedido_id" INTEGER NOT NULL,
    "accion" "accion_pago" NOT NULL,
    "tipo_responsable" "tipo_responsable" NOT NULL,
    "responsable_administrador_id" INTEGER,
    "responsable_cliente_id" INTEGER,
    "motivo" VARCHAR(500),
    "estado_pago_anterior" "estado_pago" NOT NULL,
    "estado_pago_nuevo" "estado_pago" NOT NULL,
    "fecha_registro" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auditoria_pagos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sesiones_refresco" (
    "id" SERIAL NOT NULL,
    "rol" "tipo_responsable" NOT NULL,
    "administrador_id" INTEGER,
    "cliente_id" INTEGER,
    "familia" UUID NOT NULL,
    "hash_token" VARCHAR(64) NOT NULL,
    "fecha_expiracion" TIMESTAMPTZ(3) NOT NULL,
    "fecha_reemplazo" TIMESTAMPTZ(3),
    "fecha_revocacion" TIMESTAMPTZ(3),
    "fecha_creacion" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sesiones_refresco_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "auditoria_pago_pedido_fecha_idx" ON "auditoria_pagos"("pedido_id", "fecha_registro");

-- CreateIndex
CREATE UNIQUE INDEX "sesiones_refresco_hash_token_key" ON "sesiones_refresco"("hash_token");

-- CreateIndex
CREATE INDEX "sesion_refresco_familia_idx" ON "sesiones_refresco"("familia");

-- CreateIndex
CREATE INDEX "sesion_refresco_administrador_idx" ON "sesiones_refresco"("administrador_id");

-- CreateIndex
CREATE INDEX "sesion_refresco_cliente_idx" ON "sesiones_refresco"("cliente_id");

-- CreateIndex
CREATE INDEX "pedido_estado_pago_fecha_idx" ON "pedidos"("estado_pago", "fecha_creacion");

-- CreateIndex
CREATE UNIQUE INDEX "pedido_cliente_idempotencia_key" ON "pedidos"("cliente_id", "clave_idempotencia");

-- AddForeignKey
ALTER TABLE "auditoria_pagos" ADD CONSTRAINT "auditoria_pagos_pedido_id_fkey" FOREIGN KEY ("pedido_id") REFERENCES "pedidos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auditoria_pagos" ADD CONSTRAINT "auditoria_pagos_responsable_administrador_id_fkey" FOREIGN KEY ("responsable_administrador_id") REFERENCES "administradores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auditoria_pagos" ADD CONSTRAINT "auditoria_pagos_responsable_cliente_id_fkey" FOREIGN KEY ("responsable_cliente_id") REFERENCES "clientes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sesiones_refresco" ADD CONSTRAINT "sesiones_refresco_administrador_id_fkey" FOREIGN KEY ("administrador_id") REFERENCES "administradores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sesiones_refresco" ADD CONSTRAINT "sesiones_refresco_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "clientes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
