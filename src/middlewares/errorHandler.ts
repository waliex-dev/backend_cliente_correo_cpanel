import { Request, Response, NextFunction } from 'express';

export interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
  };
}

export const errorHandler = (
  error: Error,
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  console.error('Error:', error);

  if (error.name === 'ValidationError') {
    res.status(400).json({ error: 'Validation error', message: error.message });
    return;
  }

  if (error.name === 'UnauthorizedError') {
    res.status(401).json({ error: 'Unauthorized', message: error.message });
    return;
  }

  if (error.name === 'JsonWebTokenError') {
    res.status(403).json({ error: 'Invalid token', message: error.message });
    return;
  }

  res.status(500).json({ 
    error: 'Internal server error', 
    message: process.env.NODE_ENV === 'development' ? error.message : 'Something went wrong'
  });
};
