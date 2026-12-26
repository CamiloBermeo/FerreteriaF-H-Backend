import { EstadoPedido, Prisma, PrismaClient, TipoResponsable } from '@prisma/client';

class SeedConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeedConfigurationError';
  }
}

const categoriasBase = [
  { codigo: 'herramientas', nombre: 'Herramientas' },
  { codigo: 'electricidad', nombre: 'Electricidad' },
  { codigo: 'pinturas', nombre: 'Pinturas' },
  { codigo: 'plomeria', nombre: 'Plomería' },
  { codigo: 'seguridad', nombre: 'Seguridad' },
  { codigo: 'construccion', nombre: 'Construcción' },
] as const;

const productosBase = [
  {
    sku: 'FER-TA-650',
    codigo: 'taladro-percutor',
    nombre: 'Taladro percutor 650 W',
    categoriaCodigo: 'herramientas',
    precioLista: '189900',
    precioOferta: '169900',
    stock: 4,
    destacado: true,
    descripcion: 'Producto de muestra para perforaciones en proyectos de hogar y taller.',
  },
  {
    sku: 'FER-DE-006',
    codigo: 'juego-destornilladores',
    nombre: 'Juego de destornilladores x6',
    categoriaCodigo: 'herramientas',
    precioLista: '42900',
    precioOferta: null,
    stock: 18,
    destacado: false,
    descripcion: 'Juego de seis destornilladores de muestra para tareas de ajuste y mantenimiento.',
  },
  {
    sku: 'FER-CA-012',
    codigo: 'cable-electrico',
    nombre: 'Cable eléctrico calibre 12 · 10 m',
    categoriaCodigo: 'electricidad',
    precioLista: '58900',
    precioOferta: null,
    stock: 12,
    destacado: false,
    descripcion: 'Cable eléctrico de demostración presentado en un tramo de diez metros.',
  },
  {
    sku: 'FER-BL-009',
    codigo: 'bombillo-led',
    nombre: 'Bombillo LED luz cálida 9 W',
    categoriaCodigo: 'electricidad',
    precioLista: '12900',
    precioOferta: '9900',
    stock: 5,
    destacado: false,
    descripcion: 'Bombillo LED de muestra con luz cálida.',
  },
  {
    sku: 'FER-PI-BLA-01',
    codigo: 'pintura-blanca',
    nombre: 'Pintura blanca interior · 1 galón',
    categoriaCodigo: 'pinturas',
    precioLista: '89900',
    precioOferta: '79900',
    stock: 3,
    destacado: true,
    descripcion: 'Pintura blanca interior de muestra.',
  },
  {
    sku: 'FER-RO-009',
    codigo: 'rodillo-pintura',
    nombre: 'Rodillo para pintar 9 pulgadas',
    categoriaCodigo: 'pinturas',
    precioLista: '18900',
    precioOferta: null,
    stock: 23,
    destacado: false,
    descripcion: 'Rodillo de muestra para representar herramientas de aplicación de pintura.',
  },
  {
    sku: 'FER-LL-010',
    codigo: 'llave-ajustable',
    nombre: 'Llave ajustable cromada 10 pulgadas',
    categoriaCodigo: 'plomeria',
    precioLista: '35900',
    precioOferta: null,
    stock: 8,
    destacado: false,
    descripcion: 'Llave ajustable cromada de muestra para trabajos de ajuste y plomería.',
  },
  {
    sku: 'FER-GU-001',
    codigo: 'guantes-proteccion',
    nombre: 'Guantes de protección reforzados',
    categoriaCodigo: 'seguridad',
    precioLista: '24900',
    precioOferta: null,
    stock: 15,
    destacado: false,
    descripcion: 'Guantes de protección de muestra para proyectos de taller.',
  },
  {
    sku: 'FER-CE-025',
    codigo: 'cemento-gris',
    nombre: 'Cemento gris uso general · 25 kg',
    categoriaCodigo: 'construccion',
    precioLista: '23900',
    precioOferta: null,
    stock: 11,
    destacado: false,
    descripcion: 'Referencia de cemento gris para ilustrar la categoría de construcción.',
  },
  {
    sku: 'FER-CI-AIS',
    codigo: 'cinta-aislante',
    nombre: 'Cinta aislante profesional',
    categoriaCodigo: 'electricidad',
    precioLista: '7900',
    precioOferta: null,
    stock: 31,
    destacado: false,
    descripcion: 'Cinta aislante de muestra incluida para completar el catálogo local.',
  },
  {
    sku: 'FER-GA-SEG',
    codigo: 'gafas-seguridad',
    nombre: 'Gafas de seguridad transparentes',
    categoriaCodigo: 'seguridad',
    precioLista: '15900',
    precioOferta: null,
    stock: 2,
    destacado: false,
    descripcion: 'Gafas de seguridad transparentes de muestra.',
  },
  {
    sku: 'FER-CI-TEF',
    codigo: 'cinta-teflon',
    nombre: 'Cinta selladora para tubería',
    categoriaCodigo: 'plomeria',
    precioLista: '4900',
    precioOferta: null,
    stock: 20,
    destacado: false,
    descripcion: 'Cinta selladora de muestra para ilustrar productos de plomería.',
  },
] as const;

class SeedRunner {
  private readonly prisma = new PrismaClient();

  async ejecutar(): Promise<void> {
    try {
      await this.prisma.$transaction(async (transaccion) => {
        await this.sembrarCatalogo(transaccion);
        await this.sembrarConfiguracion(transaccion);
        await this.sembrarAdministrador(transaccion);
        await this.sembrarPedidoDemostracion(transaccion);
      });
      console.info('Seed completado.');
    } finally {
      await this.prisma.$disconnect();
    }
  }

  private async sembrarCatalogo(transaccion: Prisma.TransactionClient): Promise<void> {
    for (const categoria of categoriasBase) {
      await transaccion.categoria.upsert({
        where: { codigo: categoria.codigo },
        create: categoria,
        update: {},
      });
    }

    for (const producto of productosBase) {
      const categoria = await transaccion.categoria.findUniqueOrThrow({
        where: { codigo: producto.categoriaCodigo },
        select: { id: true },
      });

      await transaccion.producto.upsert({
        where: { sku: producto.sku },
        create: {
          sku: producto.sku,
          codigo: producto.codigo,
          nombre: producto.nombre,
          descripcion: producto.descripcion,
          precioLista: new Prisma.Decimal(producto.precioLista),
          precioOferta: producto.precioOferta === null
            ? null
            : new Prisma.Decimal(producto.precioOferta),
          stock: producto.stock,
          destacado: producto.destacado,
          categoriaId: categoria.id,
        },
        update: {},
      });
    }
  }

  private async sembrarConfiguracion(transaccion: Prisma.TransactionClient): Promise<void> {
    await transaccion.configuracion.upsert({
      where: { clave: 'global' },
      create: { clave: 'global' },
      update: {},
    });
  }

  private async sembrarAdministrador(transaccion: Prisma.TransactionClient): Promise<void> {
    const correo = process.env.ADMIN_INICIAL_CORREO?.trim().toLowerCase();
    const nombre = process.env.ADMIN_INICIAL_NOMBRE?.trim();
    const telefono = process.env.ADMIN_INICIAL_TELEFONO?.trim();
    const hashContrasena = process.env.ADMIN_INICIAL_HASH_ARGON2ID;
    const hayConfiguracion = [correo, nombre, telefono, hashContrasena].some(Boolean);
    const hashArgon2idValido = hashContrasena
      ? /^\$argon2id\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+={0,2}\$[A-Za-z0-9+/]+={0,2}$/.test(hashContrasena)
      : false;

    if (!hayConfiguracion) return;
    if (
      !correo?.includes('@')
      || !nombre
      || !hashArgon2idValido
    ) {
      throw new SeedConfigurationError(
        'Configuración incompleta o inválida para el administrador inicial.',
      );
    }

    await transaccion.administrador.upsert({
      where: { correo },
      create: {
        correo,
        nombre,
        telefono: telefono || null,
        hashContrasena,
      },
      update: {
        nombre,
        telefono: telefono || null,
        hashContrasena,
      },
    });
  }

  private async sembrarPedidoDemostracion(
    transaccion: Prisma.TransactionClient,
  ): Promise<void> {
    if (process.env.SEED_PEDIDOS_DEMO !== 'true') return;

    const ambienteAplicacion = process.env.APP_ACTIV;
    const ambienteNode = process.env.NODE_ENV;
    const esProduccion = ambienteAplicacion === 'prod' || ambienteNode === 'production';
    const esDesarrolloOPruebas = ambienteAplicacion === 'dev' || ambienteNode === 'test';

    if (esProduccion || !esDesarrolloOPruebas) {
      throw new SeedConfigurationError(
        'Los pedidos de demostración solo se permiten en desarrollo o pruebas.',
      );
    }

    const correoCliente = process.env.SEED_CLIENTE_DEMO_CORREO?.trim().toLowerCase();
    if (!correoCliente) {
      throw new SeedConfigurationError(
        'Falta el cliente de prueba requerido para crear pedidos de demostración.',
      );
    }

    const cliente = await transaccion.cliente.findUnique({
      where: { correo: correoCliente },
    });
    if (!cliente) {
      throw new SeedConfigurationError(
        'No se encontró el cliente de prueba para crear el pedido de demostración.',
      );
    }

    const ambiente = ambienteAplicacion === 'dev' ? 'DEV' : 'TEST';
    const pedidosDemo: {
      estado: EstadoPedido;
      transiciones: EstadoPedido[];
    }[] = [
      { estado: EstadoPedido.NEW, transiciones: [] },
      {
        estado: EstadoPedido.IN_TRANSIT,
        transiciones: [EstadoPedido.IN_TRANSIT],
      },
      {
        estado: EstadoPedido.DELIVERED,
        transiciones: [EstadoPedido.IN_TRANSIT, EstadoPedido.DELIVERED],
      },
      {
        estado: EstadoPedido.CANCELLED,
        transiciones: [EstadoPedido.CANCELLED],
      },
    ];

    for (const pedidoDemo of pedidosDemo) {
      const numero = pedidoDemo.estado === EstadoPedido.NEW
        ? `MUESTRA-${ambiente}-0001`
        : `MUESTRA-${ambiente}-${pedidoDemo.estado}-0001`;
      const existente = await transaccion.pedido.findUnique({
        where: { numero },
        select: { id: true },
      });
      if (existente) continue;

      const referencias = [
        { sku: 'FER-TA-650', cantidad: 1 },
        { sku: 'FER-CI-AIS', cantidad: 2 },
      ] as const;

      let subtotal = new Prisma.Decimal(0);
      let descuento = new Prisma.Decimal(0);
      let total = new Prisma.Decimal(0);
      const lineas: Prisma.LineaPedidoCreateWithoutPedidoInput[] = [];

      for (const referencia of referencias) {
        const producto = await transaccion.producto.findUniqueOrThrow({
          where: { sku: referencia.sku },
        });
        const precioUnitario = producto.precioOferta ?? producto.precioLista;
        const cantidad = referencia.cantidad;
        const subtotalLinea = producto.precioLista.mul(cantidad);
        const descuentoLinea = subtotalLinea.minus(precioUnitario.mul(cantidad));
        const totalLinea = precioUnitario.mul(cantidad);

        subtotal = subtotal.plus(subtotalLinea);
        descuento = descuento.plus(descuentoLinea);
        total = total.plus(totalLinea);
        lineas.push({
          producto: { connect: { id: producto.id } },
          nombreProducto: producto.nombre,
          skuProducto: producto.sku,
          cantidad,
          precioReferenciaCop: producto.precioLista,
          precioUnitarioCop: precioUnitario,
          descuentoLineaCop: descuentoLinea,
          totalLineaCop: totalLinea,
        });
      }

      const historial: Prisma.HistorialPedidoCreateWithoutPedidoInput[] = [
        {
          estadoNuevo: EstadoPedido.NEW,
          tipoResponsable: TipoResponsable.CLIENTE,
          responsableCliente: { connect: { id: cliente.id } },
          nota: 'Pedido de demostración para desarrollo o pruebas.',
        },
      ];
      let estadoAnterior = EstadoPedido.NEW;

      for (const estadoNuevo of pedidoDemo.transiciones) {
        historial.push({
          estadoAnterior,
          estadoNuevo,
          tipoResponsable: TipoResponsable.ADMINISTRADOR,
          nota: 'Cambio de estado de demostración.',
        });
        estadoAnterior = estadoNuevo;
      }

      await transaccion.pedido.create({
        data: {
          numero,
          cliente: { connect: { id: cliente.id } },
          estado: pedidoDemo.estado,
          subtotalCop: subtotal,
          descuentoCop: descuento,
          totalCop: total,
          nombreCliente: cliente.nombre,
          correoCliente: cliente.correo,
          telefonoCliente: cliente.telefono,
          nombreEntrega: cliente.nombre,
          telefonoEntrega: cliente.telefono,
          direccionEntrega: 'Dirección de demostración',
          ciudadEntrega: 'Ciudad de prueba',
          notasEntrega: 'Pedido de demostración.',
          lineas: { create: lineas },
          historial: { create: historial },
        },
      });
    }
  }
}

void new SeedRunner().ejecutar().catch((error: unknown) => {
  if (error instanceof SeedConfigurationError) {
    console.error(error.message);
  } else {
    console.error(
      'Falló el seed por un error de persistencia. Revise la conexión sin exponer sus valores.',
    );
  }
  process.exitCode = 1;
});
