import { Request, Response, NextFunction } from 'express';
import { AuthRequest } from './errorHandler';
import { prisma } from '../lib/prisma';

export interface AuthenticatedRequest extends AuthRequest {
  user?: {
    id: string;
    email: string;
    role?: string;
  };
}

export const isAdmin = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  if (!req.user) {
    res.status(401).json({ error: 'No autenticado' });
    return;
  }

  // Fetch user with role from database
  prisma.user.findUnique({
    where: { id: req.user.id },
    select: { role: true }
  }).then(user => {
    if (!user || user.role !== 'ADMIN') {
      res.status(403).json({ 
        error: 'Forbidden',
        message: 'Se requiere rol de administrador' 
      });
      return;
    }

    // User is admin, proceed
    (req as any).user = { ...req.user, role: user.role };
    next();
  }).catch(error => {
    console.error('Error checking admin role:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  });
};
