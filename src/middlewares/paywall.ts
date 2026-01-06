import { Request, Response, NextFunction } from 'express';
import { AuthRequest } from '../middlewares/errorHandler';
import { subscriptionMiddleware, requireFullAccess, AuthenticatedRequest } from '../middlewares/subscription';

export const paywallMiddleware = (req: AuthRequest, res: Response, next: NextFunction) => {
  // Apply subscription middleware first
  subscriptionMiddleware(req as AuthenticatedRequest, res, (error?: any) => {
    if (error) return next(error);
    
    // Check if user has expired subscription
    if (!req.user) {
      return res.status(401).json({ error: 'No autenticado' });
    }

    const user = req.user as any; // Temporal cast para evitar errores de tipos
    const now = new Date();
    const isExpired = user.expiresAt < now;
    const isSuspended = user.status === 'SUSPENDED';

    // Allow listing emails even for expired users (they can see headers)
    if (req.path.includes('/api/email/') && req.method === 'GET' && !req.path.includes('/full')) {
      // Allow basic email listing for expired users
      return next();
    }

    // Block full content access for expired users
    if (isExpired || isSuspended) {
      const message = isExpired 
        ? 'Suscripción vencida. Renueva para leer el contenido completo.'
        : 'Suscripción suspendida. Contacta soporte.';
      
      return res.status(402).json({ 
        error: 'Payment Required',
        message,
        planType: user.planType,
        status: user.status,
        expiresAt: user.expiresAt
      });
    }

    next();
  });
};

export const sendEmailPaywall = (req: AuthRequest, res: Response, next: NextFunction) => {
  // Apply subscription middleware first
  subscriptionMiddleware(req as AuthenticatedRequest, res, (error?: any) => {
    if (error) return next(error);
    
    if (!req.user) {
      return res.status(401).json({ error: 'No autenticado' });
    }

    const user = req.user as any; // Temporal cast para evitar errores de tipos
    const now = new Date();
    const isExpired = user.expiresAt < now;
    const isSuspended = user.status === 'SUSPENDED';

    // Block email sending for expired users
    if (isExpired || isSuspended) {
      const message = isExpired 
        ? 'Suscripción vencida. Renueva para enviar correos.'
        : 'Suscripción suspendida. Contacta soporte.';
      
      return res.status(402).json({ 
        error: 'Payment Required',
        message,
        planType: user.planType,
        status: user.status,
        expiresAt: user.expiresAt
      });
    }

    next();
  });
};
