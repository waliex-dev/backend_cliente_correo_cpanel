import { PrismaClient } from '@prisma/client';

const globalForPrisma = global as unknown as { prisma: PrismaClient };

// Configuramos parámetros de conexión más robustos
export const prisma = 
  globalForPrisma.prisma || 
  new PrismaClient({
    datasources: {
      db: {
        // Añadimos parámetros a la URL de conexión para MySQL
        // pool_timeout: tiempo de espera para obtener conexión
        // connection_limit: cuántas conexiones simultáneas permitimos
        url: `${process.env.DATABASE_URL}?pool_timeout=30&connection_limit=10`,
      },
    },
    // Opcional: ver errores de conexión en consola para debuggear
    log: ['error'],
  });

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;