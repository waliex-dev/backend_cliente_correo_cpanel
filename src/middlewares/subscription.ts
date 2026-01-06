import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';

// Define enum constants to match Prisma schema
const PlanType = {
  FREEMIUM: 'FREEMIUM',
  EMPRENDEDOR: 'EMPRENDEDOR',
  PRO: 'PRO'
} as const;

const SubscriptionStatus = {
  ACTIVE: 'ACTIVE',
  EXPIRED: 'EXPIRED',
  SUSPENDED: 'SUSPENDED'
} as const;

export type PlanType = typeof PlanType[keyof typeof PlanType];
export type SubscriptionStatus = typeof SubscriptionStatus[keyof typeof SubscriptionStatus];

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
    planType: PlanType;
    status: SubscriptionStatus;
    maxAccounts: number;
    expiresAt: Date;
  };
}

export const subscriptionMiddleware = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'No autenticado' });
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
        id: true,
        email: true,
        planType: true,
        status: true,
        maxAccounts: true,
        expiresAt: true,
        isActive: true
      }
    });

    if (!user || !user.isActive) {
      return res.status(401).json({ error: 'Usuario no encontrado o inactivo' });
    }

    // Check if subscription is expired
    const now = new Date();
    if (user.expiresAt < now) {
      // Update status to EXPIRED if not already
      if (user.status !== SubscriptionStatus.EXPIRED) {
        await prisma.user.update({
          where: { id: user.id },
          data: { status: SubscriptionStatus.EXPIRED }
        });
        user.status = SubscriptionStatus.EXPIRED;
      }
    }

    // Attach subscription info to request
    req.user = user;
    next();
  } catch (error) {
    console.error('Error in subscription middleware:', error);
    res.status(500).json({ error: 'Error verificando suscripción' });
  }
};

export const checkAccountLimit = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'No autenticado' });
    }

    // Count current email accounts
    const accountCount = await prisma.emailAccount.count({
      where: {
        userId: req.user.id,
        isActive: true
      }
    });

    if (accountCount >= req.user.maxAccounts) {
      return res.status(403).json({ 
        error: 'Límite de cuentas alcanzado',
        message: `Tu plan ${req.user.planType} permite máximo ${req.user.maxAccounts} cuentas de correo. Actualiza tu plan para agregar más.`,
        current: accountCount,
        max: req.user.maxAccounts
      });
    }

    next();
  } catch (error) {
    console.error('Error checking account limit:', error);
    res.status(500).json({ error: 'Error verificando límite de cuentas' });
  }
};

export const requireActiveSubscription = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'No autenticado' });
    }

    const now = new Date();
    const isExpired = req.user.expiresAt < now;
    const isSuspended = req.user.status === SubscriptionStatus.SUSPENDED;

    if (isExpired || isSuspended) {
      const message = isExpired 
        ? 'Suscripción vencida. Renueva para acceder a esta función.'
        : 'Suscripción suspendida. Contacta soporte.';
      
      return res.status(402).json({ 
        error: 'Payment Required',
        message,
        planType: req.user.planType,
        status: req.user.status,
        expiresAt: req.user.expiresAt
      });
    }

    next();
  } catch (error) {
    console.error('Error checking subscription status:', error);
    res.status(500).json({ error: 'Error verificando estado de suscripción' });
  }
};

export const requireFullAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'No autenticado' });
    }

    const now = new Date();
    const isExpired = req.user.expiresAt < now;
    const isSuspended = req.user.status === SubscriptionStatus.SUSPENDED;

    if (isExpired || isSuspended) {
      const message = isExpired 
        ? 'Suscripción vencida. Renueva para leer el contenido completo.'
        : 'Suscripción suspendida. Contacta soporte.';
      
      return res.status(402).json({ 
        error: 'Payment Required',
        message,
        planType: req.user.planType,
        status: req.user.status,
        expiresAt: req.user.expiresAt
      });
    }

    next();
  } catch (error) {
    console.error('Error checking full access:', error);
    res.status(500).json({ error: 'Error verificando acceso completo' });
  }
};
